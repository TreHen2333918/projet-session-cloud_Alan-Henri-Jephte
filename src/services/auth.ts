/**
 * auth.ts - Firebase Authentication (courriel + mot de passe) et rôle de l'utilisateur.
 *
 * Le rôle vient du document Firestore /members/{uid} (champ "role"), créé à la main dans la
 * console Firebase — voir firestore.rules. Un compte connecté sans ce document n'a pas accès à
 * l'application (écran "Accès non autorisé" dans AuthGate.tsx).
 *
 * Firebase n'est initialisé qu'au premier appel (getFirebase), pas à l'import, pour que les tests
 * qui importent indirectement ce module ne touchent jamais au réseau.
 */
import { useSyncExternalStore } from "react";
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  sendPasswordResetEmail,
  signOut as firebaseSignOut,
  type Auth,
  type User
} from "firebase/auth";
import { doc, getDoc, type Firestore } from "firebase/firestore";
import init from "../init.js";
import type { UserRole } from "../state/permissions.ts";

let firebase: { auth: Auth; db: Firestore } | null = null;

function getFirebase() {
  if (!firebase) firebase = init() as { auth: Auth; db: Firestore };
  return firebase;
}

export function getFirestoreDb(): Firestore {
  return getFirebase().db;
}

// --- État de connexion, exposé à React via useSyncExternalStore ---

export type AuthStatus =
  | { kind: "loading" }
  | { kind: "signed_out" }
  | { kind: "no_access"; user: User }
  | { kind: "error"; user: User; message: string }
  | { kind: "signed_in"; user: User; role: UserRole };

let status: AuthStatus = { kind: "loading" };
const listeners = new Set<() => void>();
let started = false;

function setStatus(next: AuthStatus) {
  status = next;
  listeners.forEach(l => l());
}

async function fetchMemberRole(uid: string): Promise<UserRole | null> {
  const snap = await getDoc(doc(getFirebase().db, "members", uid));
  if (!snap.exists()) return null;
  const role = snap.data().role;
  return role === "full_access" || role === "dashboard_only" ? role : null;
}

async function resolveUser(user: User | null) {
  if (!user) {
    setStatus({ kind: "signed_out" });
    return;
  }
  setStatus({ kind: "loading" });
  try {
    const role = await fetchMemberRole(user.uid);
    setStatus(role ? { kind: "signed_in", user, role } : { kind: "no_access", user });
  } catch (e: any) {
    // Firestore refuse la lecture (permission-denied) quand la fiche n'existe pas encore pour cet
    // UID selon certaines règles ; on le traite comme "pas membre". Le reste (réseau...) est une
    // vraie erreur, affichée telle quelle avec un bouton pour réessayer.
    if (e?.code === "permission-denied") setStatus({ kind: "no_access", user });
    else setStatus({ kind: "error", user, message: "Impossible de vérifier vos droits d'accès. Vérifiez votre connexion Internet." });
  }
}

function startAuthListener() {
  if (started) return;
  started = true;
  onAuthStateChanged(getFirebase().auth, user => void resolveUser(user));
}

function subscribe(listener: () => void) {
  startAuthListener();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useAuthStatus(): AuthStatus {
  return useSyncExternalStore(subscribe, () => status);
}

export function retryAuthCheck() {
  void resolveUser(getFirebase().auth.currentUser);
}

// Rôle de l'utilisateur connecté, ou null hors connexion (tests, avant la connexion).
export function getSignedInRole(): UserRole | null {
  return status.kind === "signed_in" ? status.role : null;
}

export function getSignedInEmail(): string | null {
  return status.kind === "signed_in" ? status.user.email : null;
}

// --- Actions ---

const ERROR_MESSAGES: Record<string, string> = {
  "auth/invalid-credential": "Courriel ou mot de passe incorrect.",
  "auth/wrong-password": "Courriel ou mot de passe incorrect.",
  "auth/user-not-found": "Courriel ou mot de passe incorrect.",
  "auth/invalid-email": "Cette adresse courriel n'est pas valide.",
  "auth/user-disabled": "Ce compte a été désactivé. Contactez la coordonnatrice.",
  "auth/too-many-requests": "Trop de tentatives. Réessayez dans quelques minutes ou réinitialisez votre mot de passe.",
  "auth/network-request-failed": "Pas de connexion Internet. Vérifiez votre réseau et réessayez.",
  // Le fournisseur « Adresse e-mail/Mot de passe » n'est pas activé dans la console Firebase.
  "auth/operation-not-allowed": "La connexion par courriel n'est pas encore activée pour cette application. Contactez l'administrateur."
};

export function authErrorMessage(e: any): string {
  return ERROR_MESSAGES[e?.code] || "La connexion a échoué. Réessayez.";
}

export async function signIn(email: string, password: string): Promise<void> {
  await signInWithEmailAndPassword(getFirebase().auth, email.trim(), password);
}

export async function resetPassword(email: string): Promise<void> {
  await sendPasswordResetEmail(getFirebase().auth, email.trim());
}

// Recharge la page après la déconnexion : App.tsx branche une seule fois des écouteurs globaux
// (raccourcis clavier, modules DOM) qui ne doivent pas être doublés à la prochaine connexion.
export async function signOut(): Promise<void> {
  await firebaseSignOut(getFirebase().auth);
  window.location.reload();
}
