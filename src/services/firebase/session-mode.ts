/**
 * session-mode.ts - Which kind of session the app is running: the normal signed-in Firestore
 * session, or the development-only "local mode" (IndexedDB, no account) offered on the sign-in
 * screen by `npm run dev`. Also the one sign-out entry point used by the sidebar.
 */
import { signOutAndClearLocalData } from "./auth.ts";

const LOCAL_MODE_KEY = "outil_marie_local_mode";

export const IS_DEV_BUILD = Boolean(import.meta.env?.DEV);

export function isLocalDevMode(): boolean {
  try {
    return IS_DEV_BUILD && sessionStorage.getItem(LOCAL_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

export function enterLocalDevMode(): void {
  sessionStorage.setItem(LOCAL_MODE_KEY, "1");
  window.location.reload();
}

/**
 * Signs out (cloud) or leaves local mode (dev), then reloads the page. When changes are still
 * waiting to reach the server (offline), asks before signing out, since they would be lost.
 */
export async function endSession(): Promise<void> {
  if (isLocalDevMode()) {
    sessionStorage.removeItem(LOCAL_MODE_KEY);
    window.location.reload();
    return;
  }
  const result = await signOutAndClearLocalData();
  if (result === "pending") {
    const confirmed = confirm(
      "Certaines modifications n'ont pas encore été envoyées au serveur (connexion absente ?).\n\n" +
        "Si vous vous déconnectez maintenant, elles seront perdues. Se déconnecter quand même ?"
    );
    if (confirmed) await signOutAndClearLocalData(true);
  }
}
