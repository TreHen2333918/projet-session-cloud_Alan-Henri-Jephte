# Actions Supabase à faire ou à vérifier

L'application range maintenant ses **pièces jointes** dans Supabase Storage : soumissions, contrats,
formulaires PDF et pièces justificatives des activités. Ses **données** restent dans Firestore
(voir [ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md)).

Une personne qui gère le projet Supabase doit faire les réglages ci-dessous, dans l'ordre. Tant
qu'ils ne sont pas faits, l'application fonctionne normalement, mais la fiche d'activité indique
que le stockage des pièces jointes n'est pas configuré.

> **État au 5 décembre 2026.** Des tests automatisés couvrent l'envoi, l'ouverture et la
> suppression des fichiers avec un stockage simulé. Personne ne l'a encore essayé sur un vrai
> projet Supabase. La section 6 donne la liste de vérifications à faire.

## Comment l'accès est protégé

Il n'y a pas de deuxième compte à créer. L'application envoie à Supabase le jeton de la connexion
Firebase de la personne. Supabase vérifie ce jeton auprès de Firebase (intégration « Third-party
Auth »), puis les règles du bucket n'acceptent que les comptes courriel et mot de passe du projet
Firebase `projet-final-cloud`. Le bucket est privé : aucun fichier n'a d'adresse publique.

Il faut aussi être inscrit dans la table `membres` de Supabase (section 3). Supabase ne peut pas lire
la liste de Firestore : quand une personne quitte l'équipe, il faut la retirer aux deux endroits.

## 1. Projet Supabase

- [ ] Créer le projet, ou réutiliser celui de l'équipe. Pour la Loi 25, choisir de préférence la
      région **Canada (Central)**, `ca-central-1` (Montréal). Les contrats contiennent des
      renseignements personnels. La région ne peut plus être changée après la création.
- [ ] Ne pas utiliser pour l'application un projet qui a reçu `supabase-storage.sql`. Ce script,
      prévu pour un autre exercice, ouvre un bucket aux visiteurs anonymes.

## 2. Accepter la connexion Firebase

- [ ] Dans Supabase > Authentication > **Third-party Auth** (selon la version du tableau de bord,
      sous Authentication > Sign In / Providers), ajouter **Firebase Auth** avec l'identifiant de
      projet `projet-final-cloud`.
- [ ] La personne qui a la console Firebase peut aussi ajouter la revendication
      `role: "authenticated"` aux comptes (voir [ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md),
      section 2). Les règles de la section 3 fonctionnent avec ou sans. Si les envois échouent
      avec une erreur d'accès alors que tout le reste est fait, c'est la première chose à faire.

## 3. Créer le bucket et ses règles

- [ ] Dans Supabase > SQL Editor > New query, coller le contenu de
      [`supabase/pieces-jointes.sql`](supabase/pieces-jointes.sql), puis cliquer sur Run. Le script :
  - crée le bucket privé `pieces-jointes`, avec 25 Mo au maximum par fichier ;
  - autorise la lecture, l'ajout et la suppression aux seuls comptes de l'équipe, sous le dossier
    `activites/`.
- [ ] Dans Table Editor > `membres`, ajouter une ligne par personne en accès complet : son UID Firebase
      et le rôle `full_access`. Sans cette ligne, l'envoi et l'ouverture des fichiers sont refusés.
- [ ] Dans Storage > `pieces-jointes`, vérifier que le bucket n'est pas « Public ».
- [ ] Si le projet Firebase change de nom, remplacer `projet-final-cloud` dans le script, puis le
      relancer.

## 4. Donner l'adresse et la clé à l'application

Dans Supabase > Project Settings > API, copier deux valeurs :

- **Project URL**, par exemple `https://abcd1234.supabase.co` ;
- la clé publique **anon** (ou « publishable »).

**Jamais la clé `service_role` / « secret »** : elle donne tous les droits. Les deux valeurs
ci-dessus ne sont pas secrètes, car elles se retrouvent dans le JavaScript envoyé au navigateur.

- [ ] **Déploiement automatique** : dans GitHub > Settings > Secrets and variables > Actions, onglet
      **Variables**, créer `VITE_SUPABASE_URL` et `VITE_SUPABASE_ANON_KEY`. Le workflow
      `firebase-hosting.yml` les utilise au build. Ensuite, relancer le déploiement (nouveau push sur
      `main`, ou « Re-run » du dernier workflow).
- [ ] **Déploiement à la main et développement** : copier `.env.example` en `.env.local`, à la
      racine du dépôt, et y mettre les deux valeurs. Ce fichier est ignoré par git. `npm run dev` et
      `firebase deploy` (qui lance le build) le lisent.

## 5. Reprendre les anciennes pièces jointes

Avant, une pièce jointe était un lien vers un fichier ou un dossier du poste. Ce lien ne
fonctionnait que sur ce poste-là.

- [ ] Sur **le poste qui avait lié les fichiers**, ouvrir chaque activité concernée. Les anciennes
      pièces jointes y sont marquées « Fichier local, à téléverser » ou « Dossier local, à
      téléverser ». Cliquer sur « Téléverser pour l'équipe » ou « Téléverser le dossier ». Le
      fichier part dans Supabase, et le lien local est retiré.
- [ ] Depuis un autre poste, ces liens ne peuvent pas être lus. L'application l'indique.
- [ ] Les sous-dossiers d'un dossier téléversé sont aplatis : `2026/recu.pdf` devient
      `2026_recu.pdf`.

## 6. Vérifier après la configuration

- [ ] Connecté à l'app en ligne, dans une activité, onglet Formulaire : « Ajouter un fichier »
      (PDF). Le badge « Fichier partagé : … » apparaît.
- [ ] Depuis un autre navigateur et un autre compte, la même activité montre le fichier, et
      « Ouvrir » l'affiche.
- [ ] Soumission et contrat : « Générer le contrat (xlsx) » télécharge le fichier et le partage.
      « Afficher l'aperçu » fonctionne.
- [ ] Pièces justificatives : ajout par bouton et par glisser-déposer, aperçu, téléchargement,
      « Télécharger tout (ZIP) », retrait.
- [ ] « Retirer le fichier » : le fichier disparaît aussi de Storage > `pieces-jointes`.
- [ ] Sans connexion, aucun accès : l'adresse d'un fichier, ouverte dans un navigateur privé, doit
      répondre par une erreur.
- [ ] Sur un téléphone, le bouton « Ajouter un fichier » ouvre le sélecteur du téléphone. Il ne
      dépend plus de Chrome ou d'Edge.

## Comportements à connaître

- Remplacer ou retirer un fichier le supprime du stockage pour toute l'équipe, après confirmation.
  « Annuler » (Ctrl+Z) dans la fiche remet la description du fichier, mais pas le fichier
  supprimé : l'app affiche alors « Le fichier n'existe plus sur le serveur ».
- Supprimer une activité ne supprime pas ses fichiers de Supabase. Pour faire le ménage, les
  fichiers d'une activité sont rangés sous `activites/<numéro>/` dans le bucket.
- Une activité renumérotée garde ses fichiers : le chemin enregistré dans l'activité ne change pas.
