/**
 * cloud-sync.ts - Shares the team's data through Firestore, so every signed-in member works on the
 * same activities and configuration at the same time.
 *
 * Firestore model:
 *   activities/{activityId}  one document per activity
 *   settings/main            the shared configuration (rooms, staff, services, accounts, taxes...)
 *   recon_decisions/{key}    GL reconciliation lines marked validated/ignored by hand (key =
 *                            "account_code||reference", URI-encoded), so the whole team sees them
 * Activity and settings documents store their record as a JSON string ("json" field) plus a few
 * readable fields for the Firebase console (name, date, state, who changed it and when). Storing
 * JSON sidesteps Firestore's data-shape limits (no nested arrays, no `undefined`, field-name
 * restrictions) for records that were designed as plain JS objects. Decisions are small and flat,
 * so they are stored as plain fields.
 *
 * Stays per user/device (never sent): theme, backup reminder settings, favorites and the selected
 * period — personal preferences, not team data. The activity version history also stays in this
 * browser's IndexedDB. The imported GL file itself is never sent: each person imports it.
 *
 * How changes flow:
 *   - Out: saveDatabase() (state.ts) calls pushCloudChanges() after every save, through the
 *     hook startCloudSync() registers. It diffs appState
 *     against what was last synced and writes only the activities/settings that changed, so the
 *     ~50 call sites that mutate appState and then save don't need to know Firestore exists.
 *   - In: onSnapshot listeners apply other members' changes to appState as they happen.
 * The Firestore SDK's persistent cache (src/init.js) keeps this working offline: writes queue up
 * locally and are sent when the network comes back.
 *
 * Firestore's security rules (firestore.rules) are the real enforcement: only members can read,
 * only "full_access" members can write.
 */
import { collection, deleteDoc, doc, getDoc, getDocs, onSnapshot, serverTimestamp, setDoc, writeBatch, type DocumentData } from "firebase/firestore";
import { getFirestoreDb, getSignedInEmail, getSignedInRole } from "./auth.ts";
import { reconciliationState, reconcileLedger, setReconDecisionHook, applyRemoteReconDecision } from "./reconciliation.ts";
import { renderReconciliation } from "../components/reconciliation-mount.ts";
import { appState, notifyAppStateChange, type AppState } from "../state/store.ts";
import { DEFAULT_CONFIG } from "../state/config-defaults.ts";
import {
  sanitizeActivitiesList,
  migrateActivities,
  migrateRoomsConfig,
  migrateSalariesConfig,
  migrateServicesConfig
} from "../state/migrations.ts";
import { saveAppStateToDb, saveSafetyBackupToDb, getReconDecisionsFromDb, saveReconDecisionToDb, deleteReconDecisionFromDb } from "../state/db.ts";
import { setAfterSaveHook } from "../state/state.ts";
import { activitiesState } from "../activities-dom/activities-table-state.ts";
import { logError } from "../utils/logger.ts";
import { showToast } from "../utils/utils.ts";
import type { Activity } from "../types/activity.ts";

const ACTIVITIES = "activities";
const SETTINGS_DOC = ["settings", "main"] as const;
const RECON_DECISIONS = "recon_decisions";
// Set once this browser's reconciliation decisions have been merged with the team's (see
// syncReconDecisionsAtStart).
const RECON_SHARED_FLAG = "outil_marie_recon_decisions_shared";
// Firestore allows at most 500 writes per batch.
const BATCH_LIMIT = 450;
// Settings that belong to this device/user, not to the team.
const LOCAL_ONLY_SETTINGS = ["theme", "last_backup_date", "backup_reminder_days"] as const;
// Set once this browser's pre-sync local data has been snapshotted (see startCloudSync).
const LOCAL_BACKUP_FLAG = "outil_marie_cloud_local_backup_done";

type Settings = AppState["settings"];

let active = false;
// What Firestore currently holds, as last written or received: activity id -> JSON, and the
// shared settings JSON. pushCloudChanges() compares appState against these to find what changed.
const syncedActivities = new Map<string, string>();
let syncedSettings: string | null = null;
let failureToastShown = false;
let remoteWarningShown = false;

function canWrite(): boolean {
  return getSignedInRole() === "full_access";
}

function sharedSettings(settings: Settings): Record<string, unknown> {
  const shared: Record<string, unknown> = { ...settings };
  LOCAL_ONLY_SETTINGS.forEach(key => delete shared[key]);
  return shared;
}

function activityDocFields(act: Activity, json: string): DocumentData {
  return {
    json,
    name: act.name || "",
    date_start: act.date_start || "",
    state: act.state || "",
    deleted: !!act.deleted,
    updated_at: serverTimestamp(),
    updated_by: getSignedInEmail() || ""
  };
}

// Firestore document ids can't contain "/" and can't be "." or "..". generateUid() never produces
// those, but very old or imported data could.
function isValidDocId(id: string): boolean {
  return !!id && !id.includes("/") && id !== "." && id !== ".." && !/^__.*__$/.test(id);
}

// --- Applying data received from Firestore ---

function normalizeActivity(raw: unknown): Activity | null {
  const [act] = sanitizeActivitiesList([raw]);
  if (!act) return null;
  try {
    migrateActivities([act], appState.settings);
  } catch (e) {
    logError("cloud-sync", "migration d'une activité reçue", e);
  }
  return act as Activity;
}

function applyRemoteSettings(raw: Record<string, unknown>) {
  const local: Record<string, unknown> = {};
  LOCAL_ONLY_SETTINGS.forEach(key => (local[key] = (appState.settings as any)[key]));
  const merged = { ...appState.settings, ...raw, ...local } as Settings;
  if (!merged.accounts) merged.accounts = [...DEFAULT_CONFIG.accounts];
  if (!merged.rooms) merged.rooms = [...DEFAULT_CONFIG.rooms];
  if (!merged.departments) merged.departments = [...DEFAULT_CONFIG.departments];
  if (!merged.services) merged.services = [...DEFAULT_CONFIG.services];
  if (!merged.salaries) merged.salaries = [...DEFAULT_CONFIG.salaries];
  if (!merged.tax_rates) merged.tax_rates = { ...DEFAULT_CONFIG.tax_rates };
  try {
    migrateRoomsConfig(merged.rooms);
    migrateServicesConfig(merged.services);
    migrateSalariesConfig(merged.salaries);
  } catch (e) {
    logError("cloud-sync", "migration de la configuration reçue", e);
  }
  merged.accounts.sort((a, b) => a.code.localeCompare(b.code));
  appState.settings = merged;
  // Record the settings as normalized here, so the next push doesn't re-send them just because
  // the defaults/migrations above changed their serialized form.
  syncedSettings = JSON.stringify(sharedSettings(merged));
}

function warnIfEditing() {
  if (remoteWarningShown || !activitiesState.openedActivitySnapshot) return;
  remoteWarningShown = true;
  showToast(
    "Un membre de l'équipe vient de modifier des données. Si vous modifiez la même activité en ce moment, vérifiez-la avant d'enregistrer pour ne pas écraser ses changements.",
    "warning",
    0
  );
}

function listenForRemoteChanges() {
  const db = getFirestoreDb();

  onSnapshot(
    collection(db, ACTIVITIES),
    snap => {
      let changed = false;
      const activities = [...appState.activities];
      snap.docChanges().forEach(change => {
        // Our own writes echo back before the server confirms them; they're already in appState.
        if (change.doc.metadata.hasPendingWrites) return;
        const id = change.doc.id;
        const idx = activities.findIndex(a => a.id === id);

        if (change.type === "removed") {
          if (idx !== -1) {
            activities.splice(idx, 1);
            changed = true;
          }
          syncedActivities.delete(id);
          return;
        }

        const json = change.doc.data().json;
        if (typeof json !== "string" || syncedActivities.get(id) === json) return;
        let act: Activity | null = null;
        try {
          act = normalizeActivity(JSON.parse(json));
        } catch (e) {
          logError("cloud-sync", `activité ${id} illisible`, e);
        }
        if (!act) return;
        const normalizedJson = JSON.stringify(act);
        syncedActivities.set(id, normalizedJson);
        if (idx !== -1 && JSON.stringify(activities[idx]) === normalizedJson) return;
        if (idx === -1) activities.push(act);
        else activities[idx] = act;
        changed = true;
      });
      if (changed) {
        appState.activities = activities;
        notifyAppStateChange();
        warnIfEditing();
      }
    },
    e => logError("cloud-sync", "écoute des activités", e)
  );

  onSnapshot(
    doc(db, ...SETTINGS_DOC),
    snap => {
      if (!snap.exists() || snap.metadata.hasPendingWrites) return;
      const json = snap.data().json;
      if (typeof json !== "string" || json === syncedSettings) return;
      try {
        applyRemoteSettings(JSON.parse(json));
        notifyAppStateChange();
      } catch (e) {
        logError("cloud-sync", "configuration reçue illisible", e);
      }
    },
    e => logError("cloud-sync", "écoute de la configuration", e)
  );

  onSnapshot(
    collection(db, RECON_DECISIONS),
    snap => {
      let changed = false;
      snap.docChanges().forEach(change => {
        if (change.doc.metadata.hasPendingWrites) return;
        const decision = decisionFromDoc(change.doc.data());
        if (!decision) return;
        if (applyRemoteReconDecision(decision.key, change.type === "removed" ? null : decision)) changed = true;
      });
      if (!changed) return;
      // Re-run the matching so the reconciliation table and the dashboard counts reflect it.
      if (reconciliationState.ledgerTransactions.length > 0) reconcileLedger();
      renderReconciliation();
      notifyAppStateChange();
    },
    e => logError("cloud-sync", "écoute des décisions de rapprochement", e)
  );
}

// --- Sending local changes ---

/**
 * Writes to Firestore whatever changed in appState since the last sync. Called by saveDatabase().
 * Doesn't wait for the server: the local Firestore cache applies the write at once, and the SDK
 * retries until the server confirms (or reports an error, handled below).
 */
export function pushCloudChanges(): void {
  if (!active || !canWrite()) return;
  const db = getFirestoreDb();
  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const touchedIds: string[] = [];

  const currentIds = new Set<string>();
  for (const act of appState.activities) {
    if (!isValidDocId(act.id)) {
      logError("cloud-sync", `identifiant d'activité non synchronisable : ${act.id}`, null);
      continue;
    }
    currentIds.add(act.id);
    const json = JSON.stringify(act);
    if (syncedActivities.get(act.id) === json) continue;
    syncedActivities.set(act.id, json);
    touchedIds.push(act.id);
    const ref = doc(db, ACTIVITIES, act.id);
    const fields = activityDocFields(act, json);
    ops.push(batch => batch.set(ref, fields));
  }

  // Activities hard-removed locally (soft deletes keep the record, with deleted: true).
  for (const id of [...syncedActivities.keys()]) {
    if (currentIds.has(id)) continue;
    syncedActivities.delete(id);
    ops.push(batch => batch.delete(doc(db, ACTIVITIES, id)));
  }

  const settingsJson = JSON.stringify(sharedSettings(appState.settings));
  let settingsTouched = false;
  if (settingsJson !== syncedSettings) {
    syncedSettings = settingsJson;
    settingsTouched = true;
    ops.push(batch =>
      batch.set(doc(db, ...SETTINGS_DOC), { json: settingsJson, updated_at: serverTimestamp(), updated_by: getSignedInEmail() || "" })
    );
  }

  if (ops.length === 0) return;

  for (let i = 0; i < ops.length; i += BATCH_LIMIT) {
    const batch = writeBatch(db);
    ops.slice(i, i + BATCH_LIMIT).forEach(op => op(batch));
    batch
      .commit()
      .then(() => {
        if (failureToastShown) {
          failureToastShown = false;
          showToast("La synchronisation avec l'équipe a repris.", "success");
        }
      })
      .catch(e => {
        logError("cloud-sync", "envoi des modifications", e);
        // Forget what this batch claimed to have synced, so the next save retries it.
        touchedIds.forEach(id => syncedActivities.delete(id));
        if (settingsTouched) syncedSettings = null;
        reportSendFailure(e);
      });
  }
}

function reportSendFailure(e: any) {
  if (failureToastShown) return;
  failureToastShown = true;
  showToast(
    e?.code === "permission-denied"
      ? "Vos droits ne permettent pas de modifier les données partagées. Vos modifications restent sur cet ordinateur seulement."
      : "Les modifications n'ont pas pu être envoyées à l'équipe. Elles sont conservées et seront renvoyées au prochain enregistrement.",
    "error",
    10000
  );
}

// --- GL reconciliation decisions ---

function reconDocRef(key: string) {
  // A key holds an account code and a reference; encoding keeps any "/" out of the document id.
  return doc(getFirestoreDb(), RECON_DECISIONS, encodeURIComponent(key));
}

function reconDocFields(decision: any): DocumentData {
  return {
    key: decision.key,
    status: decision.status,
    note: decision.note || "",
    timestamp: decision.timestamp || "",
    updated_at: serverTimestamp(),
    updated_by: getSignedInEmail() || ""
  };
}

function decisionFromDoc(data: DocumentData): any | null {
  if (typeof data.key !== "string" || typeof data.status !== "string" || !data.status) return null;
  return { key: data.key, status: data.status, note: data.note || "", timestamp: data.timestamp || "" };
}

// Sends one decision change (null = cleared) as soon as it is made. Registered with
// reconciliation.ts's setReconDecisionHook by startCloudSync.
function pushReconDecision(key: string, decision: any | null): void {
  if (!active || !canWrite()) return;
  const write = decision ? setDoc(reconDocRef(key), reconDocFields(decision)) : deleteDoc(reconDocRef(key));
  write.catch(e => {
    logError("cloud-sync", "envoi d'une décision de rapprochement", e);
    reportSendFailure(e);
  });
}

/**
 * Makes this browser's copy of the decisions match the team's, before the app loads them from
 * IndexedDB. The first time on a browser, decisions made here before they were shared are sent to
 * the team instead of dropped; after that, the team's list is the reference (a decision missing
 * from it was cleared by a teammate).
 */
async function syncReconDecisionsAtStart(): Promise<void> {
  try {
    const [snap, local] = await Promise.all([getDocs(collection(getFirestoreDb(), RECON_DECISIONS)), getReconDecisionsFromDb()]);
    const shared = new Map<string, any>();
    snap.forEach(d => {
      const decision = decisionFromDoc(d.data());
      if (decision) shared.set(decision.key, decision);
    });
    let firstTime = true;
    try {
      firstTime = !localStorage.getItem(RECON_SHARED_FLAG);
    } catch {
      // Storage unavailable: treat as first time, which never deletes anything.
    }

    const toSend: any[] = [];
    for (const decision of shared.values()) await saveReconDecisionToDb(decision);
    for (const decision of local) {
      if (shared.has(decision.key)) continue;
      if (firstTime) {
        if (canWrite()) toSend.push(decision);
      } else {
        await deleteReconDecisionFromDb(decision.key);
      }
    }

    for (let i = 0; i < toSend.length; i += BATCH_LIMIT) {
      const batch = writeBatch(getFirestoreDb());
      toSend.slice(i, i + BATCH_LIMIT).forEach(decision => batch.set(reconDocRef(decision.key), reconDocFields(decision)));
      batch.commit().catch(e => {
        logError("cloud-sync", "envoi des décisions de rapprochement existantes", e);
        reportSendFailure(e);
      });
    }

    try {
      localStorage.setItem(RECON_SHARED_FLAG, new Date().toISOString());
    } catch {
      // Not critical: the next start merges again instead of mirroring.
    }
  } catch (e) {
    logError("cloud-sync", "synchronisation des décisions de rapprochement", e);
  }
}

// --- Startup ---

export type CloudStartResult =
  | { kind: "loaded" }
  // Firestore is empty and this user may write: the first upload is the user's explicit choice
  // (confirmInitialUpload / continueWithoutSync), never automatic — otherwise the first person to
  // sign in from a browser without the real data (a new PC, a test) would make empty/default data
  // the team's starting point, and the real data on the right PC would then be replaced by it.
  | { kind: "needs_upload"; activityCount: number }
  // Firestore is empty and this user can only read: nothing to load yet.
  | { kind: "empty" };

/**
 * Loads the team's data from Firestore into appState (replacing what loadDatabase() read from this
 * browser), then starts listening for changes. Must run after sign-in and before App renders.
 */
export async function startCloudSync(): Promise<CloudStartResult> {
  setAfterSaveHook(pushCloudChanges);
  setReconDecisionHook(pushReconDecision);
  const db = getFirestoreDb();
  const [activitiesSnap, settingsSnap] = await Promise.all([getDocs(collection(db, ACTIVITIES)), getDoc(doc(db, ...SETTINGS_DOC))]);
  const cloudIsEmpty = activitiesSnap.empty && !settingsSnap.exists();

  let result: CloudStartResult;
  if (cloudIsEmpty) {
    if (canWrite()) {
      return { kind: "needs_upload", activityCount: appState.activities.filter(a => !a.deleted).length };
    }
    active = true;
    result = { kind: "empty" };
  } else {
    // Keep one copy of what this browser held before the team's data replaces it, the first time
    // only — it stays restorable from Sauvegarde & Export (copies de sécurité).
    try {
      if (appState.activities.length > 0 && !localStorage.getItem(LOCAL_BACKUP_FLAG)) {
        await saveSafetyBackupToDb("avant-synchro-equipe", JSON.parse(JSON.stringify(appState)));
        localStorage.setItem(LOCAL_BACKUP_FLAG, new Date().toISOString());
      }
    } catch (e) {
      logError("cloud-sync", "copie de sécurité des données locales", e);
    }

    if (settingsSnap.exists() && typeof settingsSnap.data().json === "string") {
      applyRemoteSettings(JSON.parse(settingsSnap.data().json));
    }

    const activities: Activity[] = [];
    syncedActivities.clear();
    activitiesSnap.forEach(d => {
      const json = d.data().json;
      if (typeof json !== "string") return;
      try {
        const act = normalizeActivity(JSON.parse(json));
        if (!act) return;
        activities.push(act);
        syncedActivities.set(act.id, JSON.stringify(act));
      } catch (e) {
        logError("cloud-sync", `activité ${d.id} illisible`, e);
      }
    });
    appState.activities = activities;
    appState.favorites = (appState.favorites || []).filter(id => activities.some(a => a.id === id && !a.deleted));
    active = true;
    // Before App mounts: it loads the decisions from IndexedDB (initReconciliationHandlers).
    await syncReconDecisionsAtStart();
    // Mirror the team's data into this browser's IndexedDB right away, so the backup features
    // (exports, copies de sécurité, cross-tab sync) see the same data the screen shows.
    try {
      await saveAppStateToDb(appState);
    } catch (e) {
      logError("cloud-sync", "copie locale des données de l'équipe", e);
    }
    notifyAppStateChange();
    result = { kind: "loaded" };
  }

  listenForRemoteChanges();
  return result;
}

/** First upload: makes this browser's data the team's shared data, then keeps it in sync. */
export function confirmInitialUpload(): void {
  active = true;
  pushCloudChanges();
  // Sends this browser's reconciliation decisions too (the team has none yet).
  void syncReconDecisionsAtStart();
  listenForRemoteChanges();
}

/**
 * Opens the app on this browser's data only, without syncing (the "not now" choice). Nothing is
 * sent; the choice is offered again at the next sign-in.
 */
export function continueWithoutSync(): void {
  active = false;
}

export function isCloudSyncActive(): boolean {
  return active;
}
