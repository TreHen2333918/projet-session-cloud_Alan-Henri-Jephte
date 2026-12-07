/**
 * members.ts - Rôle de la personne connectée, lu dans le document Firestore /members/{uid}.
 *
 * Ces documents se créent à la main dans la console Firebase (voir ACTIONS_FIREBASE.md) : un compte
 * sans document n'a accès à rien, même s'il a réussi à se connecter (firestore.rules).
 */
import { doc, getDoc } from "firebase/firestore";
import { getFirebase } from "./app.ts";
import type { UserRole } from "../../state/permissions.ts";

/** The signed-in account is not a member of the team. */
export class NotMemberError extends Error {
  constructor() {
    super("Ce compte n'est pas membre de l'équipe.");
    this.name = "NotMemberError";
  }
}

/** The member's role. Throws NotMemberError for an account that isn't a member. */
export async function fetchMemberRole(uid: string): Promise<UserRole> {
  let role: unknown;
  try {
    role = (await getDoc(doc(getFirebase().db, "members", uid))).data()?.role;
  } catch (e) {
    if ((e as { code?: string })?.code === "permission-denied") throw new NotMemberError();
    throw e;
  }
  if (role === "full_access" || role === "dashboard_only") return role;
  throw new NotMemberError();
}
