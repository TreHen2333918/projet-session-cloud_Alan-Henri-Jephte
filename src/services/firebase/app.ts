/**
 * app.ts - Initialise Firebase une seule fois (application, Auth, Firestore).
 *
 * Firestore utilise un cache local persistant (IndexedDB) partagé entre les onglets : l'app reste
 * consultable et modifiable pendant une courte coupure réseau, et les écritures en attente partent
 * dès le retour de la connexion. Ce cache est vidé à la déconnexion (voir auth.ts) pour ne pas
 * laisser de données personnelles sur un poste partagé.
 */
import { initializeApp, getApps, getApp, type FirebaseApp } from "firebase/app";
import { getAuth, type Auth } from "firebase/auth";
import {
  initializeFirestore,
  getFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore
} from "firebase/firestore";
import { firebaseConfig } from "./config.ts";

interface FirebaseServices {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
}

let services: FirebaseServices | null = null;

export function getFirebase(): FirebaseServices {
  if (services) return services;

  const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
  const auth = getAuth(app);
  auth.languageCode = "fr";

  let db: Firestore;
  try {
    db = initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      ignoreUndefinedProperties: true
    });
  } catch {
    // Déjà initialisé (rechargement à chaud de Vite en développement).
    db = getFirestore(app);
  }

  services = { app, auth, db };
  return services;
}
