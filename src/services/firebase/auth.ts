/**
 * auth.ts - Connexion par courriel et mot de passe (Firebase Auth).
 *
 * Il n'y a pas d'inscription dans l'app : les comptes de l'équipe sont créés par la personne qui
 * administre le projet Firebase (voir ACTIONS_FIREBASE.md). Être connecté ne suffit pas : il faut
 * aussi être membre de l'équipe (members.ts).
 */
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut,
  setPersistence,
  browserLocalPersistence,
  browserSessionPersistence,
  type User
} from "firebase/auth";
import { terminate, clearIndexedDbPersistence, waitForPendingWrites } from "firebase/firestore";
import { getFirebase } from "./app.ts";
import type { SyncUser } from "../../state/sync-status.ts";

export function toSyncUser(user: User): SyncUser {
  const email = user.email || "";
  return {
    uid: user.uid,
    email,
    displayName: user.displayName || email.split("@")[0] || "Utilisateur"
  };
}

/** Calls `callback` with the signed-in user (or null) now and on every change. */
export function watchAuth(callback: (user: User | null) => void): () => void {
  return onAuthStateChanged(getFirebase().auth, callback);
}

/**
 * Signs in. `remember` keeps the session after the browser is closed (default); unchecked, the
 * session ends with the browser — the safer choice on a shared computer.
 */
export async function signIn(email: string, password: string, remember = true): Promise<void> {
  const { auth } = getFirebase();
  await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
  await signInWithEmailAndPassword(auth, email.trim(), password);
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(getFirebase().auth, email.trim());
}

// Local copies of team data that must not stay on a shared computer after sign-out: the
// IndexedDB database holding the automatic safety backups (full copies of the data), and the
// "recently viewed" list (activity names). UI preferences (column choices, export presets) stay.
const LOCAL_APP_DB = "outil_marie_app";
const LOCAL_KEYS_TO_CLEAR = ["outil_marie_recent_activities", "outil_marie_drawer_ui"];
const FLUSH_TIMEOUT_MS = 6000;

function deleteLocalDatabase(name: string): Promise<void> {
  return new Promise(resolve => {
    try {
      const req = indexedDB.deleteDatabase(name);
      req.onsuccess = req.onerror = () => resolve();
      // Blocked by a connection still open in this page: the deletion completes once the page
      // reloads (just below). Don't wait for it.
      req.onblocked = () => resolve();
      setTimeout(resolve, 1500);
    } catch {
      resolve();
    }
  });
}

/**
 * Signs out and removes the local Firestore cache (activities, client contact details...) and the
 * other local copies of team data from this computer, then reloads the page so no data stays in
 * memory either.
 *
 * Changes not yet confirmed by the server live only in that cache: unless `force` is set, this
 * first waits for them to be sent and returns "pending" (without signing out) if they could not
 * be, so the caller can warn that signing out now would lose them.
 */
export async function signOutAndClearLocalData(force = false): Promise<"pending" | "done"> {
  const { auth, db } = getFirebase();
  if (!force) {
    const flushed = await Promise.race([
      waitForPendingWrites(db).then(
        () => true,
        () => false
      ),
      new Promise<boolean>(resolve => setTimeout(() => resolve(false), FLUSH_TIMEOUT_MS))
    ]);
    if (!flushed) return "pending";
  }
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (e) {
    console.warn("Cache Firestore non vidé (autre onglet ouvert ?)", e);
  }
  await deleteLocalDatabase(LOCAL_APP_DB);
  try {
    LOCAL_KEYS_TO_CLEAR.forEach(key => localStorage.removeItem(key));
  } catch {
    // Storage unavailable: nothing was stored there either.
  }
  await signOut(auth);
  window.location.reload();
  return "done";
}

/**
 * Signs out without touching the data kept in this browser: for the screens shown before the
 * team's data was loaded, where the only local data could be someone's not-yet-shared work.
 */
export async function signOutKeepingLocalData(): Promise<void> {
  const { auth, db } = getFirebase();
  // Firestore's cache only holds team data already on the server: a former member's copy goes.
  try {
    await terminate(db);
    await clearIndexedDbPersistence(db);
  } catch (e) {
    console.warn("Cache Firestore non vidé (autre onglet ouvert ?)", e);
  }
  await signOut(auth);
  window.location.reload();
}

/** French message for a Firebase Auth error code, for the sign-in form. */
export function authErrorMessage(error: unknown): string {
  const code = (error as { code?: string })?.code || "";
  switch (code) {
    case "auth/invalid-email":
      return "L'adresse courriel n'est pas valide.";
    case "auth/missing-password":
      return "Entrez votre mot de passe.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
    case "auth/invalid-login-credentials":
      return "Courriel ou mot de passe incorrect.";
    case "auth/user-disabled":
      return "Ce compte a été désactivé. Contactez la personne responsable de l'application.";
    case "auth/too-many-requests":
      return "Trop de tentatives. Patientez quelques minutes ou réinitialisez votre mot de passe.";
    case "auth/network-request-failed":
      return "Connexion Internet indisponible. Vérifiez votre réseau puis réessayez.";
    case "auth/operation-not-allowed":
      return "La connexion par courriel n'est pas activée dans Firebase (voir ACTIONS_FIREBASE.md).";
    default:
      return "La connexion a échoué. Réessayez dans un instant.";
  }
}
