import { generateUid, showToast } from "../utils/utils.ts";
import { logError } from "../utils/logger.ts";

import { DEFAULT_CONFIG } from "./config-defaults.ts";
import { checkBackupReminder } from "../services/backup/reminder.ts";
import { scheduleAutoBackupWrite } from "../services/backup/auto-backup.ts";

import { type AppState, appState, setAppState, notifyAppStateChange, subscribeAppState, useAppState, CURRENT_SCHEMA_VERSION } from "./store.ts";
import { getDefaultFiscalYear } from "./date-helpers.ts";
import {
  sanitizeActivitiesList,
  migrateRoomsConfig,
  migrateSalariesConfig,
  migrateServicesConfig,
  migrateActivities
} from "./migrations.ts";
import { getAppStateFromDb, getLocalAppStateFromDb, saveAppStateToDb, saveSafetyBackupToDb, clearAllActivityVersionsFromDb, isCloudMode } from "./db.ts";
import { activitiesState } from "../activities-dom/activities-table-state.ts";
import { mergeRemoteActivities, nextSequentialId, stableStringify, type RemoteActivityChange, type ActivityLike } from "./cloud-sync-core.ts";

// Free technical services (no fee): paid technical items (location de projecteur, piano à
// queue, projecteur / équipement informatique) live in appState.settings.services instead, so
// their amounts stay modifiable from the Équipements settings tab.
const TECHNICAL_SERVICES: string[] = [
  "Microphone",
  "Éclairage de scène",
  "Musique d'ambiance",
  "Fichier audio, vidéo ou présentation PowerPoint",
  "Projecteur"
];
const BAR_DRINK_TYPES: string[] = ["Avec alcool", "Sans alcool"];
const BAR_SERVICE_TYPES: string[] = ["Service autonome", "Service d'hôtesses", "Distribution de breuvages et nettoyage de coupes"];
const HOST_DUTY_OPTIONS: string[] = ["Autre"];
const EVENT_TYPES = [
  { value: "pedagogique", label: "Activité pédagogique" },
  { value: "parascolaire", label: "Activité parascolaire" },
  { value: "spectacle", label: "Spectacle" },
  { value: "conference", label: "Conférence" },
  { value: "diffusion", label: "Diffusion d'un film ou d'un court métrage" },
  { value: "autre", label: "Autre" }
];

// Quick access (favorites) helpers
function isFavoriteActivity(id: string) {
  return (appState.favorites || []).includes(id);
}

function toggleFavoriteActivity(id: string) {
  const favorites = appState.favorites || [];
  // Always reassign to a new array, even when adding: useAppState()'s useSyncExternalStore
  // compares snapshots by reference, so mutating the existing array in place (push) leaves
  // components selecting appState.favorites unaware anything changed until some unrelated
  // re-render happens to catch it up.
  appState.favorites = favorites.includes(id) ? favorites.filter(f => f !== id) : [...favorites, id];
  saveDatabase();
}

// Bulk/rollback-style favorites access (e.g. removing favorites for a batch of deleted
// activities, with a snapshot to restore if the save fails) — same rationale as
// activities-repository.ts/settings-repository.ts: callers stop reaching into
// appState.favorites directly.
function getFavorites(): string[] {
  return appState.favorites || [];
}
function setFavorites(ids: string[]): void {
  appState.favorites = ids;
}

// Active fiscal period (top-level appState.selected_year/selected_quarters, set from the
// PeriodSelector widget). Read almost everywhere a report/filter needs "the period currently
// in view"; write only from PeriodSelector itself.
function getSelectedYear(): string {
  return appState.selected_year;
}
function setSelectedYear(year: string): void {
  appState.selected_year = year;
}
function getSelectedQuarters(): number[] {
  return appState.selected_quarters;
}
function setSelectedQuarters(quarters: number[]): void {
  appState.selected_quarters = quarters;
}

// Recently-viewed activities (ephemeral browsing history for the "Accès rapide" list — kept in
// localStorage rather than appState since it's per-device UI history, not app data to back up).
const RECENT_ACTIVITIES_KEY = "outil_marie_recent_activities";
const RECENT_ACTIVITIES_MAX = 5;

function getRecentlyViewedActivityIds(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_ACTIVITIES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

// Moves `id` to the front of the recently-viewed list (de-duplicating), capped at
// RECENT_ACTIVITIES_MAX entries. Call whenever an activity record is opened.
function recordActivityView(id: string) {
  const ids = getRecentlyViewedActivityIds().filter(existingId => existingId !== id);
  ids.unshift(id);
  localStorage.setItem(RECENT_ACTIVITIES_KEY, JSON.stringify(ids.slice(0, RECENT_ACTIVITIES_MAX)));
}

/**
 * What to do when the team's shared database turns out to be empty (first use):
 * - "ask": write nothing and throw EmptyCloudDatabaseError, so the user chooses;
 * - "copy": make the data kept in this browser the team's data;
 * - "seed": start from the default configuration.
 */
type EmptyCloudChoice = "ask" | "copy" | "seed";

class EmptyCloudDatabaseError extends Error {
  /** Activities kept in this browser, that could be copied for the team. */
  readonly localActivityCount: number;
  constructor(localActivityCount: number) {
    super("La base de données de l'équipe est vide.");
    this.name = "EmptyCloudDatabaseError";
    this.localActivityCount = localActivityCount;
  }
}

// Load DB from IndexedDB (with transparent migration from localStorage), or from Firestore once a
// signed-in session has installed the cloud adapter (see db.ts / components/auth/AuthGate.tsx).
async function loadDatabase({ emptyCloud = "seed" }: { emptyCloud?: EmptyCloudChoice } = {}): Promise<void> {
  if (isCloudMode()) {
    await loadCloudDatabase(emptyCloud);
    return;
  }
  try {
    let dbData = await getAppStateFromDb();

    if (!dbData) {
      // IndexedDB is empty, check localStorage
      const localData = localStorage.getItem("outil_marie_db");
      if (localData) {
        try {
          dbData = JSON.parse(localData);
          console.log("Migrating data from localStorage to IndexedDB...");
          await saveAppStateToDb(dbData);
          localStorage.setItem("outil_marie_db_migrated_backup", localData);
          localStorage.removeItem("outil_marie_db");
          console.log("Migration successful, backup created in localStorage under 'outil_marie_db_migrated_backup'");
        } catch (e) {
          logError("state", "conversion de l'ancienne base localStorage", e);
        }
      }
    }

    if (dbData) {
      await applyLoadedData(dbData);
    } else {
      await seedDatabase();
    }
  } catch (e) {
    logError("state", "chargement de la base IndexedDB, valeurs par défaut utilisées", e);
    await seedDatabase();
  }
}

// Puts freshly loaded data (from IndexedDB or Firestore) into appState: fills in missing
// configuration sections with defaults, then runs the in-place schema migrations behind a safety
// snapshot (see the guards below).
async function applyLoadedData(dbData: any): Promise<void> {
  appState.schema_version = dbData.schema_version || 1;
  appState.settings = dbData.settings || appState.settings;
  appState.activities = sanitizeActivitiesList(dbData.activities);
  appState.favorites = dbData.favorites || [];
  appState.selected_year = dbData.selected_year || getDefaultFiscalYear();
  appState.selected_quarters = dbData.selected_quarters || [1, 2, 3, 4];

  // Safety check: ensure accounts, rooms, departments exist
  if (!appState.settings.accounts) appState.settings.accounts = [...DEFAULT_CONFIG.accounts];
  if (!appState.settings.rooms) appState.settings.rooms = [...DEFAULT_CONFIG.rooms];
  if (!appState.settings.departments) appState.settings.departments = [...DEFAULT_CONFIG.departments];
  if (!appState.settings.salaries || appState.settings.salaries.length === 0) appState.settings.salaries = [...DEFAULT_CONFIG.salaries];
  if (!appState.settings.services) appState.settings.services = [...DEFAULT_CONFIG.services];
  if (!appState.settings.global_tasks || appState.settings.global_tasks.length === 0)
    appState.settings.global_tasks = [...DEFAULT_CONFIG.global_tasks];
  if (!appState.settings.schedulable_tasks) appState.settings.schedulable_tasks = [...DEFAULT_CONFIG.schedulable_tasks];
  if (!appState.settings.tax_rates) appState.settings.tax_rates = { ...DEFAULT_CONFIG.tax_rates };
  if (appState.settings.last_backup_date === undefined) appState.settings.last_backup_date = "";
  appState.settings.backup_reminder_days = parseInt(appState.settings.backup_reminder_days as any, 10);
  if (isNaN(appState.settings.backup_reminder_days)) {
    appState.settings.backup_reminder_days = 7;
  }

  // Sort accounts by code
  if (appState.settings.accounts) {
    appState.settings.accounts.sort((a, b) => a.code.localeCompare(b.code));
  }

  // Migrations below rewrite legacy data shapes in place and aren't reversible, so snapshot
  // the as-loaded (pre-migration) data first. Best-effort: a failure here shouldn't block
  // startup.
  try {
    await saveSafetyBackupToDb("migration", dbData);
  } catch (e) {
    logError("state", "sauvegarde de sécurité avant migration", e);
  }

  // Guard: run migrations in their own try/catch, separate from the outer one, whose only
  // other failure path is a genuinely unreadable database and calls seedDatabase() — which
  // would otherwise wipe every activity and setting if a migration bug threw partway
  // through. A migration failing here must never be treated the same as "no database".
  const preMigrationActivityCount = appState.activities.length;
  let migrationFailed = false;
  try {
    migrateRoomsConfig(appState.settings.rooms);
    migrateServicesConfig(appState.settings.services);
    migrateActivities(appState.activities, appState.settings);
    migrateSalariesConfig(appState.settings.salaries);
  } catch (e) {
    migrationFailed = true;
    logError("state", "migration des données au chargement", e);
  }

  // Second guard: even without throwing, a migration bug could still silently empty out
  // activities that existed a moment ago. Either way, fall back to the as-loaded (unmigrated)
  // data rather than let a corrupted/emptied state be what the next saveDatabase() persists —
  // the safety backup taken above remains available regardless.
  if (migrationFailed || (preMigrationActivityCount > 0 && appState.activities.length === 0)) {
    appState.settings = dbData.settings || appState.settings;
    appState.activities = sanitizeActivitiesList(dbData.activities);
    showToast(
      "La mise à jour du format des données a échoué ou a produit un résultat inattendu : vos données précédentes ont été conservées telles quelles. Une copie de sécurité est aussi disponible dans Sauvegarde & Export.",
      "error",
      12000
    );
  }

  // Drop favorites pointing at activities that no longer exist (deleted since last save)
  appState.favorites = (appState.favorites || []).filter(id => appState.activities.some(a => a.id === id && !a.deleted));
}

// Cloud counterpart of the IndexedDB path above. Unlike that path, a failure here is never
// answered by seeding defaults: the data exists on the server, it just couldn't be reached (or
// the account isn't allowed to read it), and writing defaults over it would destroy the team's
// data. The error propagates to AuthGate, which shows it with a retry button.
async function loadCloudDatabase(emptyCloud: EmptyCloudChoice): Promise<void> {
  const dbData = await getAppStateFromDb();
  if (!dbData) {
    // The server confirmed there is no data yet: first use of the shared database. Never filled
    // without the user's say: the first person to sign in may not be the one with the real data.
    if (emptyCloud === "ask") {
      const local = await getLocalAppStateFromDb().catch(() => null);
      throw new EmptyCloudDatabaseError(sanitizeActivitiesList(local?.activities).filter((a: any) => !a.deleted).length);
    }
    if (emptyCloud === "copy") {
      const local = await getLocalAppStateFromDb();
      if (!local) throw new Error("Aucune donnée à copier dans ce navigateur.");
      await applyLoadedData(local);
      if (!(await saveDatabase())) throw new Error("La copie des données vers le serveur a échoué.");
      return;
    }
    await seedDatabase();
    cloudDatabaseWasEmpty = true;
    return;
  }
  await applyLoadedData(dbData);
  if (dbData.__fromCache) {
    showToast(
      "Hors ligne : affichage de la dernière copie enregistrée sur cet ordinateur. Vos modifications seront envoyées dès le retour de la connexion.",
      "warning",
      10000
    );
  }
}

// True when this session found the shared database empty and seeded it with the default
// configuration — the UI uses it to suggest importing an existing backup (Sauvegarde & Export).
let cloudDatabaseWasEmpty = false;
function wasCloudDatabaseEmptyOnLoad(): boolean {
  return cloudDatabaseWasEmpty;
}

// Seed Initial Database with empty activities list
async function seedDatabase(): Promise<void> {
  appState.schema_version = CURRENT_SCHEMA_VERSION;
  appState.settings = {
    // The theme is a per-user preference in the shared (cloud) database: resetting the team's
    // data must not reset the current user's display choice.
    theme: isCloudMode() ? appState.settings?.theme || "dark" : "dark",
    rooms: [...DEFAULT_CONFIG.rooms],
    departments: [...DEFAULT_CONFIG.departments],
    accounts: [...DEFAULT_CONFIG.accounts].sort((a, b) => a.code.localeCompare(b.code)),
    last_backup_date: "",
    backup_reminder_days: 7,
    salaries: [...DEFAULT_CONFIG.salaries],
    services: [...DEFAULT_CONFIG.services],
    global_tasks: [...DEFAULT_CONFIG.global_tasks],
    schedulable_tasks: [...DEFAULT_CONFIG.schedulable_tasks],
    tax_rates: { ...DEFAULT_CONFIG.tax_rates }
  };

  appState.activities = [];
  appState.favorites = [];
  appState.selected_year = getDefaultFiscalYear();
  appState.selected_quarters = [1, 2, 3, 4];
  try {
    await clearAllActivityVersionsFromDb();
  } catch (e) {
    logError("state", "suppression des versions lors du seed", e);
  }
  await saveDatabase();
}

// Tracks whether the last save attempt failed, so repeated failures (e.g. IndexedDB quota
// exceeded) don't spam a toast on every keystroke — only the first failure and the eventual
// recovery are surfaced.
let lastSaveFailed = false;

// Cross-tab change notification: the app has no locking around IndexedDB, so if the user opens
// it in two tabs, the second tab's saveDatabase() calls silently overwrite whatever the first
// tab wrote. Each tab broadcasts a heartbeat after every successful save; on hearing one from a
// different tab, this tab re-reads IndexedDB and refreshes appState in place — the same
// "something changed elsewhere, re-fetch and notify subscribers" shape a real-time backend
// listener would use later, rehearsed here against IndexedDB as the data source so swapping the
// source later is a smaller change. Guarded by a feature check since BroadcastChannel doesn't
// exist in the Node test environment. Also requires `window` (rather than just checking
// BroadcastChannel itself) because Node exposes a global BroadcastChannel too — creating one
// there would leave an open handle that keeps the test process alive indefinitely.
const TAB_INSTANCE_ID = generateUid("tab");
const crossTabSyncChannel =
  typeof window !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("outil_marie_sync") : null;
// Only the drawer's open activity can carry unsaved edits (typed but not yet autosaved) that a
// plain appState refresh won't touch — refreshing elsewhere (lists, dashboard, settings) is
// always safe since nothing there holds unsaved local edits outside appState itself. So the
// warning below fires only when a drawer is open, and only once per tab session, rather than on
// every remote change.
let remoteChangeWarningShown = false;

if (crossTabSyncChannel) {
  crossTabSyncChannel.onmessage = (e: MessageEvent) => {
    if (e.data?.tabId === TAB_INSTANCE_ID) return;
    // With Firestore, every tab has its own realtime listener (applyRemoteActivities below):
    // re-reading the whole database on each save from another tab would only duplicate it.
    if (isCloudMode()) return;
    refreshFromRemoteChange();
  };
}

async function refreshFromRemoteChange(): Promise<void> {
  try {
    const dbData = await getAppStateFromDb();
    if (!dbData) return;
    appState.schema_version = dbData.schema_version || 1;
    appState.settings = dbData.settings || appState.settings;
    appState.activities = sanitizeActivitiesList(dbData.activities);
    appState.favorites = (dbData.favorites || []).filter((id: string) => appState.activities.some(a => a.id === id && !a.deleted));
    appState.selected_year = dbData.selected_year || appState.selected_year;
    appState.selected_quarters = dbData.selected_quarters || appState.selected_quarters;
    notifyAppStateChange();
  } catch (e) {
    logError("state", "rafraîchissement suite à une modification dans un autre onglet", e);
    return;
  }

  if (!remoteChangeWarningShown && activitiesState.openedActivitySnapshot) {
    remoteChangeWarningShown = true;
    showToast(
      "Les données ont été mises à jour depuis un autre onglet. Si vous modifiez actuellement une activité, enregistrez ou rechargez cette page pour éviter d'écraser ces changements.",
      "warning",
      0
    );
  }
}

// --- Realtime changes from colleagues (cloud mode) -------------------------------------------
//
// The Firestore adapter calls these with documents other people wrote. They update appState in
// place and notify subscribers, so every open screen re-renders with the colleague's change.

// Set by the UI layer (AuthGate) to also update the open activity drawer when a local activity
// has to change number — kept as a callback so this module doesn't import DOM/React code.
let localActivityRenamer: ((oldId: string, newId: string) => void) | null = null;
function setLocalActivityRenamer(fn: ((oldId: string, newId: string) => void) | null): void {
  localActivityRenamer = fn;
}

// Keeps local-only the activity currently being drafted (see drawer.ts: a draft lives in memory
// until it's actually saved), so colleagues never see a half-typed "Estimation".
function cloudShouldSkipActivity(act: ActivityLike): boolean {
  return !!act && act.id === activitiesState.draftActivityId;
}

// Gives the local activity `oldId` the next free number, because a colleague's activity already
// uses that number. `alsoTaken` holds ids arriving in the same remote batch, so the new number
// can't collide with one of those either.
function renameLocalActivity(oldId: string, alsoTaken: string[] = []): string | null {
  const act = appState.activities.find(a => a.id === oldId);
  if (!act) return null;
  const taken = new Set<string>([...appState.activities.map(a => a.id), ...alsoTaken]);
  const match = oldId.match(/^(.*)-(\d{3,})$/);
  let newId = match ? nextSequentialId(match[1], taken) : `${oldId}-2`;
  while (taken.has(newId)) newId = `${newId}-2`;

  act.id = newId;
  if (activitiesState.draftActivityId === oldId) activitiesState.draftActivityId = newId;
  appState.favorites = (appState.favorites || []).map(f => (f === oldId ? newId : f));
  try {
    localActivityRenamer?.(oldId, newId);
  } catch (e) {
    logError("state", "mise à jour de la fiche ouverte après renumérotation", e);
  }
  showToast(
    `Le numéro ${oldId} vient d'être attribué par un collègue à une autre activité. Votre activité porte maintenant le numéro ${newId}.`,
    "warning",
    12000
  );
  return newId;
}

// Called by the adapter when creating a new activity revealed that a colleague already uses its
// id: renumber ours, then show theirs.
function resolveLocalIdCollision(localId: string, remote: ActivityLike): string | null {
  const newId = renameLocalActivity(localId, [remote.id]);
  const { activities } = mergeRemoteActivities(appState.activities as unknown as ActivityLike[], [
    { type: "upsert", id: remote.id, data: sanitizeActivitiesList([remote])[0] ?? remote }
  ]);
  appState.activities = activities as unknown as AppState["activities"];
  notifyAppStateChange();
  return newId;
}

function applyRemoteSettings(shared: Record<string, unknown>): void {
  const theme = appState.settings?.theme || "dark";
  appState.settings = { ...(shared as unknown as AppState["settings"]), theme };
  notifyAppStateChange();
}

// Open activity snapshots already warned about, so one colleague typing doesn't trigger a toast
// per keystroke-save: one warning per opening of the drawer.
const warnedOpenSnapshots = new WeakSet<object>();

function applyRemoteActivities(changes: RemoteActivityChange[], newRemoteIds: Set<string>): void {
  // A remote activity we had never seen, with an id also used by one of our local (unsaved)
  // activities: the remote one was saved first, so ours changes number before the merge would
  // replace it.
  const incomingIds = changes.map(c => c.id);
  changes.forEach(change => {
    if (change.type !== "upsert" || !newRemoteIds.has(change.id)) return;
    const local = appState.activities.find(a => a.id === change.id);
    if (local && stableStringify(local) !== stableStringify(change.data)) renameLocalActivity(change.id, incomingIds);
  });

  const sanitized = changes.map(change =>
    change.type === "upsert" ? { ...change, data: sanitizeActivitiesList([change.data])[0] ?? change.data } : change
  );
  const { activities, changedIds, removedIds } = mergeRemoteActivities(appState.activities as unknown as ActivityLike[], sanitized);
  appState.activities = activities as unknown as AppState["activities"];
  if (removedIds.length > 0) {
    appState.favorites = (appState.favorites || []).filter(id => !removedIds.includes(id));
  }
  notifyAppStateChange();

  const snapshot = activitiesState.openedActivitySnapshot;
  if (!snapshot || warnedOpenSnapshots.has(snapshot)) return;
  if (removedIds.includes(snapshot.id)) {
    warnedOpenSnapshots.add(snapshot);
    showToast("L'activité ouverte vient d'être supprimée par un collègue.", "warning", 0);
  } else if (changedIds.includes(snapshot.id)) {
    warnedOpenSnapshots.add(snapshot);
    showToast(
      "Un collègue vient de modifier l'activité ouverte. Fermez puis rouvrez la fiche pour voir ses changements : sinon, vos prochaines modifications remplaceront les siennes.",
      "warning",
      0
    );
  }
}

// Save state to IndexedDB. Returns whether the write actually succeeded, so callers that
// mutate appState in place (e.g. bulk operations) can roll back their in-memory change when
// persistence fails, instead of leaving the UI showing a change that never made it to disk.
async function saveDatabase(): Promise<boolean> {
  let success = true;
  try {
    await saveAppStateToDb(appState);
    if (lastSaveFailed) {
      showToast("La sauvegarde a repris normalement.", "success");
    }
    lastSaveFailed = false;
    if (!isCloudMode()) crossTabSyncChannel?.postMessage({ tabId: TAB_INSTANCE_ID, ts: Date.now() });
  } catch (e) {
    logError("state", "sauvegarde de la base IndexedDB", e);
    if (!lastSaveFailed) {
      showToast("Échec de la sauvegarde des données. Vos dernières modifications pourraient être perdues.", "error", 8000);
    }
    lastSaveFailed = true;
    success = false;
  }
  checkBackupReminder();
  scheduleAutoBackupWrite();
  notifyAppStateChange();
  return success;
}

// Calls saveDatabase(), and if persistence fails, invokes restore() to revert the in-memory
// mutation the caller already applied (plus an optional re-render) instead of leaving the UI
// showing a change that never made it to disk. Mirrors the pattern used by the bulk
// delete/state-change handlers (src/activities-dom/render.ts).
async function saveDatabaseOrRollback(
  restore: () => void,
  errorMessage = "La modification n'a pas été enregistrée. Réessayez.",
  rerender?: () => void
): Promise<boolean> {
  const saved = await saveDatabase();
  if (!saved) {
    restore();
    showToast(errorMessage, "error", 8000);
    rerender?.();
  }
  return saved;
}

export type { AppState, EmptyCloudChoice };
export {
  EmptyCloudDatabaseError,
  DEFAULT_CONFIG,
  TECHNICAL_SERVICES,
  BAR_DRINK_TYPES,
  BAR_SERVICE_TYPES,
  HOST_DUTY_OPTIONS,
  EVENT_TYPES,
  appState,
  setAppState,
  isFavoriteActivity,
  toggleFavoriteActivity,
  getFavorites,
  setFavorites,
  getSelectedYear,
  setSelectedYear,
  getSelectedQuarters,
  setSelectedQuarters,
  getRecentlyViewedActivityIds,
  recordActivityView,
  loadDatabase,
  seedDatabase,
  saveDatabase,
  wasCloudDatabaseEmptyOnLoad,
  setLocalActivityRenamer,
  cloudShouldSkipActivity,
  resolveLocalIdCollision,
  applyRemoteSettings,
  applyRemoteActivities,
  saveDatabaseOrRollback,
  subscribeAppState,
  notifyAppStateChange,
  useAppState
};

export { activityMatchesTask } from "./tasks.ts";
export {
  getFiscalYear,
  getQuarterNumber,
  getDefaultFiscalYear,
  getFiscalYearRange,
  getQuarter,
  parseLocalDateStr,
  formatDateStrLocal
} from "./date-helpers.ts";
export {
  openAppDb,
  getReconDecisionsFromDb,
  saveReconDecisionToDb,
  deleteReconDecisionFromDb,
  addActivityVersionToDb,
  getActivityVersionsFromDb,
  pruneActivityVersions,
  clearAllActivityVersionsFromDb,
  getAppStateFromDb,
  saveAppStateToDb,
  saveSafetyBackupToDb,
  getSafetyBackupsFromDb,
  isCloudMode,
  setCloudAdapter,
  getCloudAdapter
} from "./db.ts";
export {
  sanitizeActivitiesList,
  migrateRoomsConfig,
  migrateSalariesConfig,
  migrateServicesConfig,
  migrateActivities
} from "./migrations.ts";
export {
  getActivePricingGrid,
  getActiveRateVersionField,
  getActiveSalaryRate,
  getActiveSalaryOvertimeRate,
  getSalaryTarif,
  getActiveServiceRate,
  getServiceTarif,
  getFlattenedRoomTarifs
} from "./pricing.ts";
export { saveUiState, restoreUiState } from "./ui-state.ts";
