/**
 * sync-status.ts - Small external store describing the state of the cloud synchronisation, for
 * the status pill in the header and the account section of the sidebar. Written to by the
 * Firestore adapter (src/services/firebase/cloud-adapter.ts) and the auth layer; read by React via
 * useSyncStatus(). Kept free of Firebase imports so the Node test suite can load it.
 */
import { useSyncExternalStore } from "react";

export interface SyncUser {
  uid: string;
  email: string;
  displayName: string;
}

export interface SyncStatus {
  /** "local": IndexedDB only (no signed-in session); "cloud": Firestore. */
  mode: "local" | "cloud";
  online: boolean;
  /** Number of writes sent to Firestore and not yet confirmed by the server. */
  pendingWrites: number;
  /** Last write error shown to the user, cleared on the next successful write. */
  lastError: string | null;
  /** ISO time of the last write the server confirmed (or of the last remote update received). */
  lastSyncedAt: string | null;
  user: SyncUser | null;
}

let status: SyncStatus = {
  mode: "local",
  online: typeof navigator !== "undefined" ? navigator.onLine !== false : true,
  pendingWrites: 0,
  lastError: null,
  lastSyncedAt: null,
  user: null
};

const listeners = new Set<() => void>();

export function getSyncStatus(): SyncStatus {
  return status;
}

export function updateSyncStatus(patch: Partial<SyncStatus>): void {
  status = { ...status, ...patch };
  listeners.forEach(l => {
    try {
      l();
    } catch (e) {
      console.error("Error in sync-status listener:", e);
    }
  });
}

export function subscribeSyncStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(subscribeSyncStatus, getSyncStatus);
}

/** Short French label for the current state, shared by the header pill and the sidebar. */
export function describeSyncStatus(s: SyncStatus): { tone: "ok" | "busy" | "offline" | "error" | "local"; label: string } {
  if (s.mode === "local") return { tone: "local", label: "Données locales" };
  if (s.lastError) return { tone: "error", label: "Erreur de synchronisation" };
  if (!s.online) return { tone: "offline", label: s.pendingWrites > 0 ? "Hors ligne, modifications en attente" : "Hors ligne" };
  if (s.pendingWrites > 0) return { tone: "busy", label: "Enregistrement…" };
  return { tone: "ok", label: "Synchronisé" };
}
