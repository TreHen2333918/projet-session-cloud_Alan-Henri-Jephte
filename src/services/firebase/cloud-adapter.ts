/**
 * cloud-adapter.ts - Firestore backend for the app's data (the CloudAdapter of src/state/db.ts).
 *
 * Data model (one Firebase project shared by the whole team):
 *   config/settings            shared configuration (rooms, salaries, services, accounts, taxes...)
 *   activities/{id}            one document per activity, plus a `_meta` field (author, time, token)
 *   activityVersions/{id}      version history shown in the activity's "Historique" tab
 *   reconDecisions/{key}       manually validated/ignored GL reconciliation lines
 *   users/{uid}                per-user preferences (theme, favorites, selected fiscal period)
 *
 * The app keeps mutating its in-memory appState and calling saveDatabase() as before; this adapter
 * diffs that state against what it last synced (cloud-sync-core.ts) and writes only the documents
 * that changed. A realtime listener brings colleagues' changes back in (startRealtime), so the
 * same data is visible to everyone within a second or so.
 *
 * Activity numbers are sequential ("2627-015"), so two people creating an activity at the same
 * time could pick the same number. New activities are therefore checked against the server before
 * being created, Firestore rules refuse to overwrite another person's new document (createdToken),
 * and the listener flags remote activities that arrive with an id this client also uses locally —
 * in all three cases the local activity gets the next free number instead (hooks.resolveIdCollision).
 */
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  documentId,
  getDocFromCache,
  getDocFromServer,
  getDocs,
  getDocsFromCache,
  getDocsFromServer,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type DocumentData,
  type DocumentSnapshot,
  type Firestore,
  type QuerySnapshot,
  type Unsubscribe,
  type WriteBatch
} from "firebase/firestore";
import type { CloudAdapter } from "../../state/db.ts";
import {
  chunk,
  changedSettingsKeys,
  decodeDocId,
  diffActivities,
  encodeDocId,
  findNestedArrayPath,
  snapshotSettings,
  splitSettings,
  stableStringify,
  toFirestoreData,
  type ActivityLike,
  type RemoteActivityChange
} from "../../state/cloud-sync-core.ts";
import { getSyncStatus, updateSyncStatus, type SyncUser } from "../../state/sync-status.ts";

const ACTIVITIES = "activities";
const CONFIG = "config";
const SETTINGS_DOC = "settings";
const VERSIONS = "activityVersions";
const RECON = "reconDecisions";
const USERS = "users";

const BATCH_LIMIT = 400; // Firestore allows 500 writes per batch; keep a margin.
const IN_QUERY_LIMIT = 30; // Max values of a Firestore "in" filter.
const LOAD_TIMEOUT_MS = 12000;
// A write is "done" for the UI once Firestore has queued it locally; past this delay without a
// server confirmation (offline, slow network) we stop waiting and let it complete in background.
const WRITE_CONFIRM_TIMEOUT_MS = 8000;

export const LOCAL_THEME_KEY = "outil_marie_theme";

export interface ActivityMeta {
  createdToken?: string;
  createdBy?: string;
  updatedBy?: string;
  /** ISO time of the last write the server recorded (null while unknown). */
  updatedAt?: string | null;
}

export interface CloudHooks {
  /** Activities kept local-only (an unsaved draft): neither written nor treated as deleted. */
  shouldSkipActivity(act: ActivityLike): boolean;
  /**
   * A new local activity can't be created because a colleague's activity already uses its id:
   * rename the local one, add the remote one to appState, and return the new local id (or null).
   */
  resolveIdCollision(localId: string, remote: ActivityLike, remoteMeta: ActivityMeta): string | null;
  onRemoteSettings(shared: Record<string, unknown>): void;
  /**
   * Colleagues' changes. `newRemoteIds` lists upserted ids this client had never synced: when one
   * of them also exists locally, it's an id collision with a local activity (see above).
   */
  onRemoteActivities(changes: RemoteActivityChange[], newRemoteIds: Set<string>): void;
  /** Ask the app for another save (after a collision renamed a local activity). */
  requestSave(): void;
  /** A write failed after saveAppState() had already returned (offline queue, late refusal). */
  onBackgroundWriteError(message: string): void;
}

export class CloudAccessError extends Error {
  readonly reason: "offline" | "permission";
  constructor(reason: "offline" | "permission", message: string) {
    super(message);
    this.reason = reason;
    this.name = "CloudAccessError";
  }
}

export interface FirestoreCloudAdapter extends CloudAdapter {
  startRealtime(): void;
  dispose(): void;
  getActivityMeta(id: string): ActivityMeta | undefined;
}

function isPermissionError(e: unknown): boolean {
  return (e as { code?: string })?.code === "permission-denied";
}

function errorMessage(e: unknown): string {
  if (isPermissionError(e)) return "Accès refusé par Firestore (règles de sécurité ou compte non autorisé).";
  const code = (e as { code?: string })?.code;
  if (code === "unavailable") return "Serveur Firestore injoignable.";
  if (code === "resource-exhausted") return "Quota Firestore dépassé.";
  return (e as Error)?.message || "Erreur inconnue.";
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(Object.assign(new Error("timeout"), { code: "deadline-exceeded" })), ms);
    promise.then(
      v => {
        clearTimeout(timer);
        resolve(v);
      },
      e => {
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

function readMeta(raw: unknown): ActivityMeta {
  if (!raw || typeof raw !== "object") return {};
  const m = raw as Record<string, any>;
  const ts = m.updatedAt;
  return {
    createdToken: typeof m.createdToken === "string" ? m.createdToken : undefined,
    createdBy: typeof m.createdBy === "string" ? m.createdBy : undefined,
    updatedBy: typeof m.updatedBy === "string" ? m.updatedBy : undefined,
    updatedAt: ts && typeof ts.toDate === "function" ? ts.toDate().toISOString() : null
  };
}

function splitDoc(raw: DocumentData): { data: Record<string, unknown>; meta: ActivityMeta } {
  const { _meta, ...data } = raw;
  return { data, meta: readMeta(_meta) };
}

function readLocalTheme(): string | null {
  try {
    return localStorage.getItem(LOCAL_THEME_KEY);
  } catch {
    return null;
  }
}

function writeLocalTheme(theme: string): void {
  try {
    localStorage.setItem(LOCAL_THEME_KEY, theme);
  } catch {
    // Storage unavailable (private mode): the theme still syncs through Firestore.
  }
}

/**
 * `readOnly` is for members the rules don't let write (dashboard_only): the app still "saves" on its
 * own (a migration at load, a change of period), and each of those writes would be refused. Only
 * their own preferences are sent.
 */
export function createFirestoreAdapter(
  db: Firestore,
  user: SyncUser,
  hooks: CloudHooks,
  { readOnly = false }: { readOnly?: boolean } = {}
): FirestoreCloudAdapter {
  // What the server is known to hold, as last written or received by this client.
  const syncedActivities = new Map<string, string>(); // activity id -> stableStringify(data)
  const activityMeta = new Map<string, ActivityMeta>();
  const pendingCreateTokens = new Map<string, string>(); // activity id -> token of our in-flight create
  let syncedSettings: Map<string, string> | null = null; // null: no settings document yet
  let syncedPrefs: string | null = null;

  let saveChain: Promise<void> = Promise.resolve();
  const unsubscribers: Unsubscribe[] = [];
  let disposed = false;

  const settingsRef = () => doc(db, CONFIG, SETTINGS_DOC);
  const activityRef = (id: string) => doc(db, ACTIVITIES, encodeDocId(id));
  const prefsRef = () => doc(db, USERS, user.uid);
  const newToken = () => `${user.uid}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const authorship = () => ({ updatedBy: user.email, updatedAt: serverTimestamp() });

  function activityIdOf(snap: DocumentSnapshot, data: Record<string, unknown>): string {
    return typeof data.id === "string" && data.id ? data.id : decodeDocId(snap.id);
  }

  // Tracks a write until the server confirms it: drives the "Enregistrement… / Synchronisé" pill.
  // Resolves once confirmed, or after WRITE_CONFIRM_TIMEOUT_MS if still pending (it then finishes
  // in background); rejects if the write is refused before that.
  function track(write: Promise<unknown>, onError?: (e: unknown) => void): Promise<void> {
    updateSyncStatus({ pendingWrites: getSyncStatus().pendingWrites + 1 });
    let settled = false;
    let returned = false;
    const finished = write.then(
      () => {
        settled = true;
        updateSyncStatus({
          pendingWrites: Math.max(0, getSyncStatus().pendingWrites - 1),
          lastError: null,
          lastSyncedAt: new Date().toISOString()
        });
      },
      e => {
        settled = true;
        updateSyncStatus({ pendingWrites: Math.max(0, getSyncStatus().pendingWrites - 1), lastError: errorMessage(e) });
        onError?.(e);
        if (returned) hooks.onBackgroundWriteError(errorMessage(e));
        throw e;
      }
    );
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (!settled) {
          returned = true;
          resolve();
        }
      }, WRITE_CONFIRM_TIMEOUT_MS);
      finished.then(
        () => {
          clearTimeout(timer);
          returned = true;
          resolve();
        },
        e => {
          clearTimeout(timer);
          if (!returned) {
            returned = true;
            reject(e);
          }
        }
      );
    });
  }

  function assertStorable(label: string, value: unknown) {
    const path = findNestedArrayPath(value);
    if (path) throw new Error(`${label} : tableau imbriqué non supporté par Firestore (${path}).`);
  }

  async function loadAppState(): Promise<any | null> {
    let settingsSnap: DocumentSnapshot;
    let activitiesSnap: QuerySnapshot;
    let fromCache = false;
    try {
      [settingsSnap, activitiesSnap] = await withTimeout(
        Promise.all([getDocFromServer(settingsRef()), getDocsFromServer(collection(db, ACTIVITIES))]),
        LOAD_TIMEOUT_MS
      );
    } catch (e) {
      if (isPermissionError(e)) {
        throw new CloudAccessError("permission", "Votre compte n'a pas accès aux données (règles Firestore).");
      }
      // Offline or server unreachable: fall back to this computer's cache, if it has one.
      try {
        settingsSnap = await getDocFromCache(settingsRef());
        activitiesSnap = await getDocsFromCache(collection(db, ACTIVITIES));
        fromCache = true;
      } catch {
        throw new CloudAccessError(
          "offline",
          "Impossible de joindre le serveur et aucune copie locale n'est disponible. Vérifiez la connexion Internet."
        );
      }
    }

    let prefs: Record<string, any> = {};
    try {
      const prefsSnap = await withTimeout(fromCache ? getDocFromCache(prefsRef()) : getDocFromServer(prefsRef()), LOAD_TIMEOUT_MS);
      if (prefsSnap.exists()) prefs = prefsSnap.data();
    } catch {
      // Preferences are a convenience: fall back to defaults rather than block the app.
    }

    if (!settingsSnap.exists() && activitiesSnap.empty) {
      if (fromCache) {
        throw new CloudAccessError("offline", "Première connexion hors ligne : une connexion Internet est requise pour charger les données.");
      }
      syncedSettings = null;
      syncedPrefs = null;
      return null; // Confirmed empty by the server: first use, the app seeds its defaults.
    }

    const activities: Record<string, unknown>[] = [];
    activitiesSnap.docs.forEach(d => {
      const { data, meta } = splitDoc(d.data());
      const id = activityIdOf(d, data);
      data.id = id;
      syncedActivities.set(id, stableStringify(data));
      activityMeta.set(id, meta);
      activities.push(data);
    });

    let settings: Record<string, unknown> | undefined;
    let schemaVersion: number | undefined;
    if (settingsSnap.exists()) {
      const { data } = splitDoc(settingsSnap.data());
      syncedSettings = snapshotSettings(data);
      const { schema_version, ...rest } = data;
      schemaVersion = typeof schema_version === "number" ? schema_version : undefined;
      settings = rest;
    } else {
      syncedSettings = null;
    }

    const theme = typeof prefs.theme === "string" ? prefs.theme : readLocalTheme() || "dark";
    const storedPrefs = {
      theme: prefs.theme,
      favorites: prefs.favorites,
      selected_year: prefs.selected_year,
      selected_quarters: prefs.selected_quarters
    };
    syncedPrefs = stableStringify(storedPrefs);

    return {
      schema_version: schemaVersion,
      settings: settings ? { ...settings, theme } : undefined,
      activities,
      favorites: Array.isArray(prefs.favorites) ? prefs.favorites : [],
      selected_year: typeof prefs.selected_year === "string" ? prefs.selected_year : "",
      selected_quarters: Array.isArray(prefs.selected_quarters) ? prefs.selected_quarters : [1, 2, 3, 4],
      __fromCache: fromCache
    };
  }

  // --- Writing ---------------------------------------------------------------------------

  function persistPrefs(state: any): void {
    const prefs = {
      theme: state.settings?.theme || "dark",
      favorites: Array.isArray(state.favorites) ? state.favorites : [],
      selected_year: state.selected_year || "",
      selected_quarters: Array.isArray(state.selected_quarters) ? state.selected_quarters : [1, 2, 3, 4]
    };
    writeLocalTheme(prefs.theme);
    const json = stableStringify(prefs);
    if (json === syncedPrefs) return;
    const previous = syncedPrefs;
    syncedPrefs = json;
    // Preferences never block or fail a save: a refused write only gets logged.
    setDoc(prefsRef(), { ...toFirestoreData(prefs), email: user.email, updatedAt: serverTimestamp() }, { merge: true }).catch(e => {
      syncedPrefs = previous;
      console.warn("Préférences utilisateur non enregistrées", e);
    });
  }

  /** Server copies of the given (new) activity ids that already exist, keyed by activity id. */
  async function findExistingActivities(ids: string[]): Promise<Map<string, { data: Record<string, unknown>; meta: ActivityMeta }>> {
    const found = new Map<string, { data: Record<string, unknown>; meta: ActivityMeta }>();
    for (const group of chunk(ids, IN_QUERY_LIMIT)) {
      const snap = await withTimeout(
        getDocsFromServer(query(collection(db, ACTIVITIES), where(documentId(), "in", group.map(encodeDocId)))),
        LOAD_TIMEOUT_MS
      );
      snap.docs.forEach(d => {
        const { data, meta } = splitDoc(d.data());
        found.set(activityIdOf(d, data), { data: { ...data, id: activityIdOf(d, data) }, meta });
      });
    }
    return found;
  }

  async function persist(state: any): Promise<void> {
    if (disposed) return;
    persistPrefs(state);
    if (readOnly) return;

    const ops: ((b: WriteBatch) => void)[] = [];
    const reverts: (() => void)[] = [];

    // Shared settings: written field by field (only the sections that changed).
    const shared: Record<string, unknown> = {
      ...splitSettings(state.settings).shared,
      schema_version: typeof state.schema_version === "number" ? state.schema_version : 1
    };
    assertStorable("Configuration", shared);
    if (syncedSettings === null) {
      const data = toFirestoreData(shared);
      ops.push(b => b.set(settingsRef(), { ...data, _meta: authorship() }));
      reverts.push(() => {
        syncedSettings = null;
      });
      syncedSettings = snapshotSettings(shared);
    } else {
      const current = syncedSettings;
      const changed = changedSettingsKeys(shared, current);
      if (changed.length > 0) {
        const data: Record<string, unknown> = { _meta: authorship() };
        changed.forEach(k => {
          data[k] = shared[k] === undefined ? deleteField() : toFirestoreData(shared[k]);
        });
        ops.push(b => b.set(settingsRef(), data, { mergeFields: [...changed, "_meta"] }));
        const previous = new Map(changed.map(k => [k, current.get(k)]));
        changed.forEach(k => {
          if (shared[k] === undefined) current.delete(k);
          else current.set(k, stableStringify(shared[k]));
        });
        reverts.push(() => previous.forEach((v, k) => (v === undefined ? current.delete(k) : current.set(k, v))));
      }
    }

    // Activities: updates of known documents and deletions go in regular batches...
    const diff = diffActivities(state.activities || [], syncedActivities, hooks.shouldSkipActivity);
    const creates = diff.upserts.filter(u => !syncedActivities.has(u.id));
    diff.upserts
      .filter(u => syncedActivities.has(u.id))
      .forEach(u => {
        assertStorable(`Activité ${u.id}`, u.activity);
        const m = activityMeta.get(u.id) || {};
        const createdToken = m.createdToken || newToken();
        const createdBy = m.createdBy || user.email;
        const data = { ...toFirestoreData(u.activity), _meta: { createdToken, createdBy, ...authorship() } };
        ops.push(b => b.set(activityRef(u.id), data));
        const previous = syncedActivities.get(u.id);
        const previousMeta = activityMeta.get(u.id);
        syncedActivities.set(u.id, u.json);
        activityMeta.set(u.id, { createdToken, createdBy, updatedBy: user.email, updatedAt: new Date().toISOString() });
        reverts.push(() => {
          if (previous === undefined) syncedActivities.delete(u.id);
          else syncedActivities.set(u.id, previous);
          if (previousMeta) activityMeta.set(u.id, previousMeta);
        });
      });
    diff.deletes.forEach(id => {
      ops.push(b => b.delete(activityRef(id)));
      const previous = syncedActivities.get(id);
      const previousMeta = activityMeta.get(id);
      syncedActivities.delete(id);
      activityMeta.delete(id);
      reverts.push(() => {
        if (previous !== undefined) syncedActivities.set(id, previous);
        if (previousMeta) activityMeta.set(id, previousMeta);
      });
    });

    const confirmations: Promise<void>[] = chunk(ops, BATCH_LIMIT).map(group => {
      const batch = writeBatch(db);
      group.forEach(op => op(batch));
      return track(batch.commit(), () => reverts.forEach(r => r()));
    });

    // ...while new activities are created separately, after an id collision check.
    confirmations.push(createActivities(creates));

    await Promise.all(confirmations);
  }

  async function createActivities(creates: { id: string; json: string; activity: ActivityLike }[]): Promise<void> {
    if (creates.length === 0) return;
    creates.forEach(c => assertStorable(`Activité ${c.id}`, c.activity));

    let existing = new Map<string, { data: Record<string, unknown>; meta: ActivityMeta }>();
    if (typeof navigator === "undefined" || navigator.onLine !== false) {
      try {
        existing = await findExistingActivities(creates.map(c => c.id));
      } catch (e) {
        if (isPermissionError(e)) throw e;
        // Can't check (offline/slow): create anyway. The Firestore rules still refuse to overwrite
        // a colleague's activity, and the realtime listener reports the collision if one happened.
      }
    }

    const toCreate: typeof creates = [];
    let renamed = false;
    creates.forEach(c => {
      const remote = existing.get(c.id);
      const ownToken = pendingCreateTokens.get(c.id);
      if (remote && !(ownToken && remote.meta.createdToken === ownToken)) {
        // A colleague already created this id: adopt theirs, renumber ours.
        syncedActivities.set(c.id, stableStringify(remote.data));
        activityMeta.set(c.id, remote.meta);
        if (hooks.resolveIdCollision(c.id, remote.data as ActivityLike, remote.meta)) renamed = true;
      } else {
        toCreate.push(c);
      }
    });

    if (toCreate.length > 0) {
      const batch = writeBatch(db);
      const created: { id: string; json: string; token: string }[] = [];
      toCreate.forEach(c => {
        const token = pendingCreateTokens.get(c.id) || newToken();
        pendingCreateTokens.set(c.id, token);
        batch.set(activityRef(c.id), {
          ...toFirestoreData(c.activity),
          _meta: { createdToken: token, createdBy: user.email, ...authorship() }
        });
        created.push({ id: c.id, json: c.json, token });
      });
      const commit = batch.commit().then(() => {
        created.forEach(c => {
          // Unless the realtime listener already recorded it.
          if (!syncedActivities.has(c.id)) syncedActivities.set(c.id, c.json);
          activityMeta.set(c.id, { createdToken: c.token, createdBy: user.email, updatedBy: user.email, updatedAt: new Date().toISOString() });
          pendingCreateTokens.delete(c.id);
        });
      });
      await track(commit);
    }

    if (renamed) hooks.requestSave();
  }

  function saveAppState(state: any): Promise<void> {
    const run = saveChain.catch(() => undefined).then(() => persist(state));
    saveChain = run;
    return run;
  }

  // --- Realtime ----------------------------------------------------------------------------

  function startRealtime(): void {
    if (disposed || unsubscribers.length > 0) return;

    const onListenError = (e: unknown) => {
      console.error("Écoute Firestore interrompue", e);
      updateSyncStatus({ lastError: errorMessage(e) });
    };

    unsubscribers.push(
      onSnapshot(
        settingsRef(),
        snap => {
          if (snap.metadata.hasPendingWrites || !snap.exists()) return;
          const { data } = splitDoc(snap.data());
          const incoming = snapshotSettings(data);
          const before = syncedSettings;
          const changed =
            before === null || incoming.size !== before.size || [...incoming].some(([k, v]) => before.get(k) !== v);
          syncedSettings = incoming;
          if (!changed) return;
          const { schema_version: _schemaVersion, ...rest } = data;
          hooks.onRemoteSettings(rest);
          updateSyncStatus({ lastSyncedAt: new Date().toISOString() });
        },
        onListenError
      )
    );

    unsubscribers.push(
      onSnapshot(
        collection(db, ACTIVITIES),
        snap => {
          const changes: RemoteActivityChange[] = [];
          const newRemoteIds = new Set<string>();
          snap.docChanges().forEach(change => {
            if (change.doc.metadata.hasPendingWrites) return; // Our own write, already applied locally.
            const { data, meta } = splitDoc(change.doc.data());
            const id = activityIdOf(change.doc, data);
            if (change.type === "removed") {
              if (!syncedActivities.has(id)) return;
              syncedActivities.delete(id);
              activityMeta.delete(id);
              changes.push({ type: "remove", id });
              return;
            }
            data.id = id;
            const json = stableStringify(data);
            const wasSynced = syncedActivities.has(id);
            const ownToken = pendingCreateTokens.get(id);
            const isOwnCreate = ownToken !== undefined && meta.createdToken === ownToken;
            if (isOwnCreate) pendingCreateTokens.delete(id);
            activityMeta.set(id, meta);
            if (wasSynced && syncedActivities.get(id) === json) return;
            syncedActivities.set(id, json);
            if (!wasSynced && !isOwnCreate) newRemoteIds.add(id);
            changes.push({ type: "upsert", id, data: data as ActivityLike });
          });
          if (changes.length === 0) return;
          hooks.onRemoteActivities(changes, newRemoteIds);
          updateSyncStatus({ lastSyncedAt: new Date().toISOString() });
        },
        onListenError
      )
    );

    const onOnline = () => updateSyncStatus({ online: true });
    const onOffline = () => updateSyncStatus({ online: false });
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    unsubscribers.push(() => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    });
  }

  function dispose(): void {
    disposed = true;
    unsubscribers.splice(0).forEach(u => u());
  }

  // --- Version history & reconciliation decisions ----------------------------------------

  function versionFromDoc(data: DocumentData) {
    return {
      versionId: data.versionId,
      activityId: data.activityId,
      timestamp: data.timestamp,
      state: data.state,
      activityData: data.activityData,
      author: data.author || ""
    };
  }

  async function getActivityVersions(activityId: string): Promise<any[]> {
    const snap = await getDocs(query(collection(db, VERSIONS), where("activityId", "==", activityId)));
    return snap.docs.map(d => versionFromDoc(d.data()));
  }

  async function addActivityVersion(record: any): Promise<void> {
    if (readOnly) return;
    const data = toFirestoreData({ ...record, author: user.email });
    assertStorable("Version d'activité", data);
    await track(setDoc(doc(db, VERSIONS, encodeDocId(String(record.versionId))), { ...data, createdAt: serverTimestamp() }));
  }

  async function deleteVersionDocs(docIds: string[]): Promise<void> {
    await Promise.all(
      chunk(docIds, BATCH_LIMIT).map(group => {
        const batch = writeBatch(db);
        group.forEach(id => batch.delete(doc(db, VERSIONS, id)));
        return track(batch.commit());
      })
    );
  }

  async function pruneActivityVersions(activityId: string, maxVersions: number): Promise<void> {
    if (readOnly) return;
    const snap = await getDocs(query(collection(db, VERSIONS), where("activityId", "==", activityId)));
    if (snap.size <= maxVersions) return;
    const sorted = [...snap.docs].sort((a, b) => new Date(a.data().timestamp).getTime() - new Date(b.data().timestamp).getTime());
    await deleteVersionDocs(sorted.slice(0, sorted.length - maxVersions).map(d => d.id));
  }

  async function clearAllActivityVersions(): Promise<void> {
    if (readOnly) return;
    const snap = await getDocs(collection(db, VERSIONS));
    await deleteVersionDocs(snap.docs.map(d => d.id));
  }

  async function getReconDecisions(): Promise<any[]> {
    const snap = await getDocs(collection(db, RECON));
    return snap.docs.map(d => {
      const { author: _author, ...decision } = d.data();
      return decision;
    });
  }

  async function saveReconDecision(decision: any): Promise<void> {
    if (readOnly) return;
    await track(setDoc(doc(db, RECON, encodeDocId(decision.key)), { ...toFirestoreData(decision), author: user.email }));
  }

  async function deleteReconDecision(key: string): Promise<void> {
    if (readOnly) return;
    await track(deleteDoc(doc(db, RECON, encodeDocId(key))));
  }

  return {
    loadAppState,
    saveAppState,
    getReconDecisions,
    saveReconDecision,
    deleteReconDecision,
    addActivityVersion,
    getActivityVersions,
    pruneActivityVersions,
    clearAllActivityVersions,
    startRealtime,
    dispose,
    getActivityMeta: (id: string) => activityMeta.get(id)
  };
}
