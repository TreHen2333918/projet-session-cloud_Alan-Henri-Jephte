/* ==========================================================================
   app/common/init.js — initialiser Firebase, une seule fois

   Version « connexion-firebase-auth » des notes, portée à Next.js :
   init() retourne { auth, db }.

   Préparation (console Firebase) :
     1. Créer un projet
     2. Enregistrer une app Web → coller firebaseConfig ci-dessous
     3. Firestore Database → Créer une base (mode test)
     4. Authentication → Adresse e-mail/Mot de passe → Activer
     5. npm install firebase
   ========================================================================== */

import { initializeApp, getApps, getApp } from "firebase/app";
import { getAuth } from "firebase/auth";
import { getFirestore, initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "firebase/firestore";

export default function init() {
    // Collez ici la configuration de VOTRE projet, à la place des À_REMPLACER.
    const firebaseConfig = {
        apiKey: "AIzaSyCEJIenA1EtHIAH4XUnZ8BZJslw6uS0r5c",
        authDomain: "outil-marie.firebaseapp.com",
        projectId: "outil-marie",
        storageBucket: "outil-marie.firebasestorage.app",
        messagingSenderId: "1065973811294",
        appId: "1:1065973811294:web:ea2354cfb5b94d4c9e0ccf"
    };

    // init() est appelée par plusieurs composants. initializeApp() deux fois
    // lève une erreur : on réutilise l'app déjà créée si elle existe.
    const isNew = getApps().length === 0;
    const app = isNew ? initializeApp(firebaseConfig) : getApp();

    // Cache local persistant (IndexedDB) partagé entre onglets : l'application reste utilisable
    // hors ligne, et les écritures faites hors ligne sont envoyées au retour du réseau.
    // initializeFirestore() ne peut être appelé qu'une fois par app, d'où le getFirestore() sinon.
    const db = isNew
        ? initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) })
        : getFirestore(app);

    return { auth: getAuth(app), db };
}
