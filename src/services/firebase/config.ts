/**
 * config.ts - Configuration Web du projet Firebase « projet-final-cloud ».
 *
 * Ces valeurs ne sont pas secrètes : elles identifient le projet auprès des serveurs Google et se
 * retrouvent de toute façon dans le JavaScript envoyé au navigateur. La protection des données
 * repose sur l'authentification et sur les règles Firestore (firestore.rules), pas sur le fait de
 * cacher cette clé. Voir ACTIONS_FIREBASE.md pour restreindre la clé aux domaines de l'app.
 */
export const firebaseConfig = {
  apiKey: "AIzaSyBP71PkGHaEWyWlMP-552_Y7a9056kPOW0",
  authDomain: "projet-final-cloud.firebaseapp.com",
  projectId: "projet-final-cloud",
  storageBucket: "projet-final-cloud.firebasestorage.app",
  messagingSenderId: "489924662291",
  appId: "1:489924662291:web:e54c1cdb24e9cb4f44dbe6"
};
