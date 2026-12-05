/**
 * cloud-sync-core.ts - Pure helpers (no Firebase, no DOM) behind the Firestore synchronisation.
 *
 * The rest of the app keeps working on the single in-memory `appState` object, exactly as it did
 * with IndexedDB. What changes is how that object is persisted: instead of writing the whole blob
 * on every save, the cloud adapter (src/services/firebase/cloud-adapter.ts) stores one Firestore
 * document per activity plus one shared settings document, and only writes what actually changed.
 * Everything here is the deterministic part of that — diffing, merging remote changes back in,
 * encoding keys into document ids — kept separate so it can be unit-tested under plain Node.
 */

/**
 * Deterministic JSON: same output for two values that are equal as data, whatever the key order.
 * Firestore returns map keys in its own (sorted) order, so a plain JSON.stringify of a document
 * read back from the server would differ from the local object that produced it — this is what
 * the diff/merge below compares instead. Follows JSON.stringify's rules otherwise (undefined and
 * functions dropped from objects, NaN/Infinity become null).
 */
export function stableStringify(value: unknown): string {
  return JSON.stringify(sortKeysDeep(value)) ?? "null";
}

function sortKeysDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(v => (v === undefined || typeof v === "function" ? null : sortKeysDeep(v)));
  if (value && typeof value === "object") {
    const src = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    Object.keys(src)
      .sort()
      .forEach(k => {
        const v = src[k];
        if (v === undefined || typeof v === "function") return;
        out[k] = sortKeysDeep(v);
      });
    return out;
  }
  return value;
}

/**
 * Plain-data copy suitable for a Firestore write: drops undefined values and functions, turns
 * NaN/Infinity into null (same as a JSON round trip, which is exactly what this is).
 */
export function toFirestoreData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value ?? null));
}

/**
 * Firestore rejects arrays that directly contain arrays. Returns the path of the first such
 * nesting found (e.g. "reservations[0].matrix[1]"), or null when the value can be stored as is.
 */
export function findNestedArrayPath(value: unknown, path = ""): string | null {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      const itemPath = `${path}[${i}]`;
      if (Array.isArray(item)) return itemPath;
      const nested = findNestedArrayPath(item, itemPath);
      if (nested) return nested;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const nested = findNestedArrayPath(v, path ? `${path}.${k}` : k);
      if (nested) return nested;
    }
  }
  return null;
}

// --- Settings ------------------------------------------------------------------------------

/**
 * Settings keys that belong to each user rather than to the team. `theme` used to live in the
 * shared settings blob; with several people on the same data, one person switching to dark mode
 * must not switch everybody else.
 */
export const PER_USER_SETTINGS_KEYS = ["theme"] as const;

/** Splits appState.settings into the part shared by the team and the per-user part. */
export function splitSettings(settings: Record<string, unknown> | null | undefined): {
  shared: Record<string, unknown>;
  perUser: Record<string, unknown>;
} {
  const shared: Record<string, unknown> = {};
  const perUser: Record<string, unknown> = {};
  Object.entries(settings || {}).forEach(([k, v]) => {
    if ((PER_USER_SETTINGS_KEYS as readonly string[]).includes(k)) perUser[k] = v;
    else shared[k] = v;
  });
  return { shared, perUser };
}

/**
 * Top-level keys of the shared settings whose value differs from what was last synced. Settings
 * are written key by key (an update of only the changed fields), so two people editing different
 * sections of Configuration at the same time (rooms vs. accounts, say) don't overwrite each other.
 */
export function changedSettingsKeys(shared: Record<string, unknown>, synced: Map<string, string>): string[] {
  const keys = new Set([...Object.keys(shared), ...synced.keys()]);
  return [...keys].filter(k => stableStringify(shared[k]) !== (synced.get(k) ?? stableStringify(undefined))).sort();
}

/** Snapshot of the shared settings, key by key, in the form changedSettingsKeys() compares against. */
export function snapshotSettings(shared: Record<string, unknown>): Map<string, string> {
  return new Map(Object.entries(shared).map(([k, v]) => [k, stableStringify(v)]));
}

// --- Activities ----------------------------------------------------------------------------

export interface ActivityLike {
  id: string;
  name?: string;
  [key: string]: unknown;
}

export interface ActivityDiff {
  /** Activities whose stored version is missing or out of date, with their serialized form. */
  upserts: { id: string; json: string; activity: ActivityLike }[];
  /** Ids that were synced before but no longer exist locally (hard-deleted or renamed). */
  deletes: string[];
}

/**
 * Compares the local activities with what was last synced (id -> stableStringify of the stored
 * version) and returns the minimal set of writes. `shouldSkip` lets the caller keep some activities
 * local-only (an unsaved draft, an activity without a name): they're neither written nor treated as
 * deleted.
 */
export function diffActivities(
  activities: ActivityLike[],
  synced: Map<string, string>,
  shouldSkip: (act: ActivityLike) => boolean = () => false
): ActivityDiff {
  const upserts: ActivityDiff["upserts"] = [];
  const present = new Set<string>();
  const seen = new Set<string>();

  activities.forEach(act => {
    if (!act || typeof act.id !== "string" || !act.id) return;
    // Two local activities with the same id: only the first one is persisted (a second would
    // silently overwrite the first's document). The duplicate stays visible locally.
    if (seen.has(act.id)) return;
    seen.add(act.id);
    if (shouldSkip(act)) {
      present.add(act.id);
      return;
    }
    present.add(act.id);
    const json = stableStringify(act);
    if (synced.get(act.id) !== json) upserts.push({ id: act.id, json, activity: act });
  });

  const deletes = [...synced.keys()].filter(id => !present.has(id));
  return { upserts, deletes };
}

export type RemoteActivityChange = { type: "upsert"; id: string; data: ActivityLike } | { type: "remove"; id: string };

export interface RemoteMergeResult {
  activities: ActivityLike[];
  /** Ids whose local copy was replaced or added. */
  changedIds: string[];
  /** Ids removed locally because they were deleted remotely. */
  removedIds: string[];
}

/**
 * Applies remote changes onto the local activities array without disturbing its order: a modified
 * activity is replaced at the same index (code like the drawer's autosave keeps array indexes for
 * a short while), a new one is appended, a deleted one is dropped. Changes identical to the local
 * copy (typically the echo of our own write) are ignored. Returns a new array; the input is not
 * mutated.
 */
export function mergeRemoteActivities(current: ActivityLike[], changes: RemoteActivityChange[]): RemoteMergeResult {
  const activities = [...current];
  const changedIds: string[] = [];
  const removedIds: string[] = [];

  changes.forEach(change => {
    const idx = activities.findIndex(a => a && a.id === change.id);
    if (change.type === "remove") {
      if (idx !== -1) {
        activities.splice(idx, 1);
        removedIds.push(change.id);
      }
      return;
    }
    if (idx === -1) {
      activities.push(change.data);
      changedIds.push(change.id);
    } else if (stableStringify(activities[idx]) !== stableStringify(change.data)) {
      activities[idx] = change.data;
      changedIds.push(change.id);
    }
  });

  return { activities, changedIds, removedIds };
}

// --- Document ids --------------------------------------------------------------------------

/**
 * Firestore document ids can't contain "/" and can't be "." or ".." or look like "__x__".
 * Reconciliation decisions are keyed by "account||reference" (free text from the ledger), so they
 * go through this reversible encoding before becoming document ids.
 */
export function encodeDocId(key: string): string {
  const encoded = encodeURIComponent(key).replace(/\./g, "%2E");
  return encoded.startsWith("__") ? `%5F%5F${encoded.slice(2)}` : encoded || "%00";
}

export function decodeDocId(id: string): string {
  if (id === "%00") return "";
  return decodeURIComponent(id);
}

/** Splits a list into chunks of at most `size` items (Firestore batches are capped). */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/**
 * Next free "<prefix>-NNN" activity number given the ids already taken. Same numbering scheme as
 * generateNextActivityId() in activities-dom/drawer.ts, but over an explicit list of ids so the
 * collision handling can include ids that only exist remotely.
 */
export function nextSequentialId(prefix: string, takenIds: Iterable<string>): string {
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const regex = new RegExp("^" + escapedPrefix + "-(\\d{3,})$");
  let maxSeq = 0;
  for (const id of takenIds) {
    const match = typeof id === "string" ? id.match(regex) : null;
    if (match) maxSeq = Math.max(maxSeq, parseInt(match[1], 10));
  }
  return `${prefix}-${String(maxSeq + 1).padStart(3, "0")}`;
}
