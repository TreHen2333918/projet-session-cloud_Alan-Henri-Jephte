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
import { getFirestore } from "firebase/firestore";

export default function init() {
    // Collez ici la configuration de VOTRE projet, à la place des À_REMPLACER.
    const firebaseConfig = {
        apiKey: "AIzaSyBP71PkGHaEWyWlMP-552_Y7a9056kPOW0",
        authDomain: "projet-final-cloud.firebaseapp.com",
        projectId: "projet-final-cloud",
        storageBucket: "projet-final-cloud.firebasestorage.app",
        messagingSenderId: "489924662291",
        appId: "1:489924662291:web:e54c1cdb24e9cb4f44dbe6"
    };

    // init() est appelée par plusieurs composants. initializeApp() deux fois
    // lève une erreur : on réutilise l'app déjà créée si elle existe.
    const app = getApps().length ? getApp() : initializeApp(firebaseConfig);

    return { auth: getAuth(app), db: getFirestore(app) };
}
