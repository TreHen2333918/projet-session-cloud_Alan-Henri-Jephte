# Actions Firebase à faire ou à vérifier

Le code ne peut pas faire les réglages ci-dessous. Une personne qui a accès au projet Firebase
**projet-final-cloud** doit les faire, dans l'ordre, pour que la version en ligne fonctionne.

> **État au 5 décembre 2026.** Des tests automatisés couvrent le mode en ligne (connexion, base
> partagée, synchronisation) avec un Firestore simulé. Personne ne l'a encore essayé sur le vrai
> projet Firebase, faute d'un compte pour s'y connecter. Une fois les sections 1, 2, 4 et 5
> terminées, suivre la liste de vérifications de la section 9.

## 0. Outils

- [ ] Installer la CLI avec `npm install -g firebase-tools`. Se connecter avec `firebase login`, sur
      un compte propriétaire ou éditeur du projet. `.firebaserc` désigne déjà le projet par défaut.

## 1. Urgent : déployer les règles Firestore

À l'origine, le dépôt contenait les règles du « mode test » de Firebase :
`allow read, write: if request.time < timestamp.date(2026, 11, 17);`. Si ces règles sont encore en
ligne, **elles ont expiré le 17 novembre 2026. Firestore refuse alors toute lecture et toute
écriture**, et l'app affiche une erreur d'accès après la connexion.

- [ ] Lancer `firebase deploy --only firestore`. Cette commande publie les règles
      (`firestore.rules`) et les index (`firestore.indexes.json`).
- [ ] Dans la console, ouvrir Firestore Database > Règles. Vérifier que la version publiée commence
      par « Règles de sécurité de la base partagée ».
- [ ] Facultatif : vérifier dans le Rules Playground qu'une lecture de `activities/x` est refusée
      sans authentification. Elle doit être acceptée pour un utilisateur connecté par courriel et
      mot de passe.

Les règles prévoient un seul rôle :

- Toute personne connectée avec un compte courriel et mot de passe du projet lit et modifie les
  données de l'équipe.
- Chaque écriture porte le courriel de son auteur et l'heure du serveur.
- Seul leur propriétaire peut lire ses préférences (`users/{uid}`).
- Tout le reste est refusé.

Le déploiement automatique (section 5) ne publie pas les règles. Elles se déploient à la main, pour
qu'un push ne puisse pas ouvrir la base par erreur.

Les index ne demandent aucune action particulière. L'app ne fait que des requêtes simples, et les
index automatiques suffisent. Le seul réglage désactive l'indexation de l'instantané stocké dans
`activityVersions.activityData`. Ce champ est volumineux et aucune requête ne l'utilise.

## 2. Authentification

- [ ] Dans Authentication > Méthode de connexion, activer **Adresse e-mail/Mot de passe**.
- [ ] Sur la même page, **désactiver Anonyme**. L'ancien `firebase.json` l'activait. Les règles
      refusent déjà ces connexions, mais autant fermer la porte.
- [ ] **Obligatoire : désactiver l'inscription publique.** Dans Authentication > Paramètres > Actions
      des utilisateurs, décocher « Activer la création (inscription) ». La clé Web du projet est
      publique, car toute app Firebase l'inclut dans son JavaScript. Tant que l'inscription reste
      ouverte, n'importe qui peut se créer un compte par l'API. Avec un seul rôle, ce compte lirait
      toutes les données, coordonnées des clients comprises. Si l'option n'apparaît pas, activer la
      liste blanche de la section 3, qui ferme la même faille du côté des données.
- [ ] Dans Authentication > Paramètres > Domaines autorisés, vérifier la présence de
      `projet-final-cloud.web.app`, `projet-final-cloud.firebaseapp.com` et `localhost` (ce dernier
      sert au développement). Ajouter tout domaine personnalisé.
- [ ] Dans Authentication > Modèles > Réinitialisation du mot de passe, choisir le français et un nom
      d'expéditeur reconnaissable. C'est ce courriel qu'envoie le lien « Mot de passe oublié » de
      l'écran de connexion.
- [ ] Facultatif : fixer une longueur minimale dans Authentication > Paramètres > Règles de mot de
      passe (12 caractères, par exemple).

### Créer les comptes de l'équipe

- [ ] Dans Authentication > Utilisateurs > Ajouter un utilisateur, créer un compte par personne, avec
      son courriel et un mot de passe temporaire. Transmettre ce mot de passe par un autre canal que
      le courriel. La personne en choisit ensuite un nouveau avec « Mot de passe oublié ».
- [ ] Quand une personne quitte l'équipe, désactiver ou supprimer son compte. Si la section 3 est en
      place, retirer aussi son courriel de `team`.

L'app ne propose pas d'inscription et ne gère pas les comptes. Tout se fait dans la console.

### Pièces jointes dans Supabase : revendication `role` (recommandé)

Les pièces jointes sont rangées dans Supabase Storage, qui accepte le jeton de la connexion Firebase
(voir [ACTIONS_SUPABASE.md](ACTIONS_SUPABASE.md)). Supabase recommande que ce jeton porte la
revendication `role: "authenticated"`, ce que Firebase n'ajoute pas tout seul. Les règles du bucket
fonctionnent aussi sans elle. Si les envois de fichiers échouent avec une erreur d'accès alors que
Supabase est configuré, ajouter cette revendication.

- [ ] Avec le SDK Admin, dans un dossier à part (`npm install firebase-admin`), avec une clé de
      compte de service du projet (Paramètres du projet > Comptes de service > Générer une clé ;
      ne jamais la commiter) :

      ```js
      // ajouter-role.mjs, à lancer avec : node ajouter-role.mjs
      import { initializeApp, cert } from "firebase-admin/app";
      import { getAuth } from "firebase-admin/auth";
      initializeApp({ credential: cert("./cle-compte-service.json") });
      const auth = getAuth();
      let pageToken;
      do {
        const page = await auth.listUsers(1000, pageToken);
        for (const u of page.users) {
          await auth.setCustomUserClaims(u.uid, { ...(u.customClaims || {}), role: "authenticated" });
        }
        pageToken = page.pageToken;
      } while (pageToken);
      ```

- [ ] Relancer ce script après la création de nouveaux comptes. La revendication s'applique à la
      connexion suivante de chaque personne (ou au plus tard une heure après).

## 3. Facultatif, recommandé : liste blanche `team`

Cette liste limite l'accès aux courriels inscrits dans une collection, même si un compte est créé
par un autre moyen.

- [ ] Dans Firestore, créer la collection `team`, avec un document par personne. L'**identifiant du
      document est le courriel exact du compte**, en minuscules. Le contenu est libre (par exemple
      un champ `nom`).
- [ ] Dans `firestore.rules`, la fonction `isTeamMember()` contient une ligne en commentaire :
      `&& exists(/databases/$(database)/documents/team/$(request.auth.token.email))`. L'ajouter juste
      avant le point-virgule du `return`, puis lancer `firebase deploy --only firestore:rules`.
- [ ] Se connecter avec un compte absent de `team` et vérifier que le message d'accès refusé
      s'affiche.

Aucune règle n'ouvre la collection `team` à l'app. Elle se gère uniquement dans la console.

## 4. Restreindre la clé API

- [ ] Dans Google Cloud Console > API et services > Identifiants, ouvrir « Browser key (auto created
      by Firebase) ». Sous Restrictions relatives aux applications, choisir **Sites Web** et ajouter
      `https://projet-final-cloud.web.app/*`, `https://projet-final-cloud.firebaseapp.com/*` et
      `http://localhost:5173/*`.
- [ ] Recharger l'app en ligne et se connecter. Une restriction mal saisie bloque la connexion avec
      l'erreur `auth/requests-from-referer-...-are-blocked`.

La clé n'est pas un secret : la restreindre empêche seulement de l'utiliser depuis un autre site.
La sécurité des données repose sur les sections 1 à 3.

## 5. Hébergement et déploiement

Vite construit maintenant l'app (`npm run build`, dans le dossier `dist/`). Firebase Hosting la sert
à la racine de https://projet-final-cloud.web.app. `firebase.json` règle la réécriture vers
`index.html`, les en-têtes de sécurité et un cache long pour `assets/`.

- [ ] Faire le premier déploiement à la main : `npm ci`, puis `firebase deploy --only hosting`. Le
      `predeploy` lance le build.
- [ ] Pour le déploiement automatique, ajouter le secret GitHub
      **`FIREBASE_SERVICE_ACCOUNT_PROJET_FINAL_CLOUD`**. Le workflow qui l'utilise est
      `.github/workflows/firebase-hosting.yml`.
      - Méthode la plus simple : `firebase init hosting:github` crée le compte de service et le
        secret. Cette commande ajoute aussi ses propres fichiers de workflow : les supprimer, car
        `firebase-hosting.yml` fait déjà le travail. Vérifier avec `git status` qu'aucun autre
        fichier n'a changé.
      - À la main : créer un compte de service avec le rôle « Administrateur Firebase Hosting » et
        coller sa clé JSON dans le secret.

      Ensuite, chaque push sur `main` met l'app en ligne, et chaque pull request reçoit un lien de
      prévisualisation. Sans le secret, le workflow s'arrête avec un avertissement.
- [ ] Le workflow GitHub Pages a été retiré : désactiver Pages dans GitHub > Settings > Pages.
      **Avant**, faire l'export de la section 6 depuis l'ancienne adresse. Les données de l'ancienne
      version sont rangées dans le navigateur et liées à cette adresse : elles deviennent
      inaccessibles quand le site disparaît.

## 6. Reprendre les données existantes

L'ancienne version gardait tout dans le navigateur de chaque poste. La base partagée part donc vide.

- [ ] Sur le poste qui a les données à jour, ouvrir l'**ancienne** version. Dans Sauvegarde, cliquer
      sur « Sauvegarder la base de données (Fichier JSON) ». On peut aussi reprendre le fichier de
      sauvegarde automatique de l'ancienne version.
- [ ] Une seule personne fait l'import, connectée à la nouvelle version. À la première connexion sur
      une base vide, un bandeau propose « Importer une sauvegarde ». Sinon, passer par Sauvegarde >
      Restauration des données. Importer le fichier, puis vérifier les salles, la configuration et
      les activités.
- [ ] Demander à l'équipe d'attendre la fin de l'import avant d'ajouter des activités. Sinon, deux
      numérotations risquent de se chevaucher.

Les pièces jointes vont dans Supabase Storage, pas dans Firebase Storage
([ACTIONS_SUPABASE.md](ACTIONS_SUPABASE.md)). Les anciens liens vers des fichiers du poste se
téléversent depuis la fiche de l'activité, sur le poste qui les avait créés. Si Firebase Storage a
été activé dans la console avec les règles du mode test, le fermer avec
`allow read, write: if false;`.

## 7. Supabase

Les pièces jointes sont dans Supabase Storage, géré par une autre personne : tout est dans
[ACTIONS_SUPABASE.md](ACTIONS_SUPABASE.md). Côté Firebase, la seule action liée est la revendication
`role` de la section 2. `supabase-storage.sql` concerne un autre exercice : ne pas l'exécuter sur le
projet de l'app.

## 8. Loi 25 : à valider avec le Cégep

L'audit `loi25.txt` partait d'une application entièrement locale. Ce n'est plus le cas.

- Les renseignements personnels sont maintenant stockés chez Google : noms, courriels, téléphones et
  adresses des responsables d'activité et de facturation. Les pièces jointes (contrats,
  formulaires) sont chez Supabase, dans la région choisie à la création de son projet
  (`ca-central-1`, Montréal, recommandée). La base se trouve dans la région
  `northamerica-northeast2` (Toronto), donc hors Québec. La région d'une base Firestore ne peut pas
  être changée. Pour héberger la base à Montréal (`northamerica-northeast1`), il faudrait en créer
  une nouvelle.
- Pour un organisme public, deux situations demandent une **évaluation des facteurs relatifs à la
  vie privée (EFVP)** avant la mise en service : un système d'information qui traite des
  renseignements personnels, et la communication de ces renseignements hors Québec. La personne
  responsable de la protection des renseignements personnels du Cégep doit valider ce point.
- Déjà en place dans le code :
  - connexion obligatoire, sans inscription possible dans l'app ;
  - règles qui refusent tout accès non authentifié ;
  - cache local vidé à la déconnexion ;
  - case « Se souvenir de moi » à décocher sur un poste partagé ;
  - mention de confidentialité sur l'écran de connexion.
- Reste à décider : qui gère les comptes, combien de temps les activités sont conservées, et la
  tenue d'un registre des incidents.

## 9. Vérifier après le déploiement

Rien de ce qui suit n'a pu être vérifié sans accès au vrai projet. À cocher une fois les sections 1,
2, 4 et 5 terminées.

- [ ] Connexion avec un compte de l'équipe : l'app se charge et la pastille en haut indique
      « Synchronisé ».
- [ ] Mauvais mot de passe : le message « Courriel ou mot de passe incorrect. » s'affiche.
- [ ] « Mot de passe oublié » : le courriel arrive en français (vérifier les indésirables).
- [ ] Deux navigateurs, deux comptes : une activité créée dans l'un apparaît dans l'autre en
      quelques secondes. Même chose pour une modification de la configuration.
- [ ] Deux personnes créent une activité au même moment : chacune reçoit un numéro différent.
- [ ] Hors ligne (DevTools > Réseau > Hors ligne) : après la modification d'une activité, la
      pastille indique « Hors ligne ». Au retour du réseau, la modification est envoyée.
- [ ] Déconnexion : l'écran de connexion revient. Dans DevTools > Application > IndexedDB, les bases
      `firestore/...` et `outil_marie_app` ont disparu.
- [ ] Sur un téléphone : connexion, menu, liste des activités, calendrier filtré par salle et
      tableau de bord.
- [ ] Export Excel : les nouvelles colonnes et les feuilles « PAR MOIS » et « PAR CATÉGORIE »
      s'ouvrent dans Excel.

## 10. Définitions du tableau de bord à faire valider

Le document des besoins ne précise pas ces calculs. Voici les choix faits, à confirmer avec les
services communautaires (le code se trouve dans `src/services/dashboard-insights.ts`).

- **Heures** : les heures réservées des créneaux, comptées salle par salle, sans le montage ni le
  démontage. Par exemple, une activité dans deux salles de 14 h à 16 h compte 4 h. Une activité
  sans créneau daté utilise ses propres dates et heures.
- **Soir** : un créneau qui commence à 17 h ou plus tard. Le seuil se règle dans le tableau de bord,
  de 16 h à 19 h, et reste mémorisé sur l'ordinateur.
- **Facturées** : une date de facturation est saisie, ou l'état est « Facturée ».
- **Non facturées**, en trois catégories :
  - *À facturer* : des revenus, et l'état est approuvée, planifiée ou terminée ;
  - *Non confirmées* : des revenus, et l'état est brouillon ou soumise ;
  - *Sans frais* : aucun revenu.
- **Période** : une activité compte dans le mois ou le trimestre de sa date de début.
- **Catégorie de client** : le type de client de la grille tarifaire, pris sur la première
  réservation tarifée. À défaut, Interne ou Externe selon la fiche ; sinon, « Non précisée ».
- **Filtre par salle ou par moment** : les heures restent exactes. Les revenus d'une activité sont
  répartis au prorata des heures conservées par le filtre.

Les mêmes définitions servent aux nouvelles colonnes de l'export Excel (catégorie, mois, heures,
jour ou soir, facturation), ainsi qu'aux feuilles « PAR MOIS » et « PAR CATÉGORIE ».
