# Outil Marie

Outil de gestion des activités, de la facturation et du rapprochement comptable.

L'application est en ligne sur https://projet-final-cloud.web.app (Firebase
Hosting). Toute l'équipe partage les mêmes données (salles, personnel, tarifs,
activités, réservations), rangées dans une base Firestore et mises à jour en
temps réel sur chaque poste.

Les réglages à faire dans la console Firebase sont listés dans
[ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md) : règles, comptes et déploiement. Les
pièces jointes sont dans Supabase Storage, dont les réglages sont dans
[ACTIONS_SUPABASE.md](ACTIONS_SUPABASE.md).

## Démarrage

1. Ouvrir l'adresse de l'application et se connecter avec son courriel et son
   mot de passe. L'application ne propose pas d'inscription : la personne qui
   administre le projet Firebase crée les comptes. « Mot de passe oublié »
   envoie un lien de réinitialisation par courriel. Sur un poste partagé,
   décocher « Se souvenir de moi » pour que la session se ferme avec le
   navigateur.
2. Les six sections principales sont accessibles depuis le menu de gauche ou
   avec les raccourcis clavier **Alt+1** à **Alt+6** :

   | Raccourci | Section              |
   | --------- | --------------------- |
   | Alt+1     | Tableau de bord       |
   | Alt+2     | Journal des activités |
   | Alt+3     | Rapprochement GL      |
   | Alt+4     | Rapport de compte     |
   | Alt+5     | Configuration         |
   | Alt+6     | Sauvegarde            |

## Travail en équipe

- **Accès simultané** : chaque modification est enregistrée sur le serveur et
  apparaît chez les collègues en quelques secondes. Une pastille en haut de
  l'écran indique l'état : « Synchronisé », « Enregistrement… », « Hors ligne »
  ou « Erreur de synchronisation ».
- **Coupure réseau** : l'application reste utilisable. Les modifications
  partent au retour de la connexion.
- **Déconnexion** (bas du menu) : les données copiées sur l'ordinateur sont
  effacées. Si des modifications n'ont pas encore atteint le serveur,
  l'application le signale avant de déconnecter.
- **Membres et rôles** : seuls les comptes inscrits comme membres ont accès aux
  données, en accès complet ou au tableau de bord seulement (lecture seule).

## Pièces jointes

La soumission, le contrat, le formulaire PDF et les pièces justificatives d'une
activité sont partagés avec toute l'équipe, dans Supabase Storage :

- « Ajouter un fichier » ou glisser-déposer, dans tous les navigateurs, y compris
  sur téléphone ;
- « Ouvrir », aperçu, téléchargement, ou « Télécharger tout (ZIP) » pour les
  pièces justificatives ;
- seules les personnes connectées y ont accès.

Les anciennes pièces jointes, liées à un fichier ou à un dossier d'un poste,
sont marquées « à téléverser » : depuis ce poste, un bouton les envoie dans le
stockage partagé. Réglages : [ACTIONS_SUPABASE.md](ACTIONS_SUPABASE.md).

## Sur téléphone et tablette

L'application s'adapte aux petits écrans :

- le menu s'ouvre avec le bouton en haut à gauche ;
- la liste des activités garde les colonnes essentielles (le reste est dans la
  fiche) ;
- la fiche d'une activité, le calendrier et les fenêtres occupent tout l'écran ;
- les tableaux trop larges défilent sur le côté.

## Calendrier

Le bouton Calendrier affiche les activités les jours où leurs salles sont
réservées, en vue jour, semaine, mois ou liste. Le bouton « Salles » au-dessus
de la grille filtre sur une ou plusieurs salles, et ce choix reste mémorisé sur
l'ordinateur. Chaque entrée indique l'heure, les salles et la personne
responsable.

## Tableau de bord

Le tableau de bord (Alt+1) donne les chiffres de gestion sans passer par Excel.

- **Filtres** : période (les trimestres choisis en haut de l'écran, un mois ou
  des dates), catégorie de client, département, salle, jour ou soir (le soir
  commence à 17 h par défaut, réglable).
- **Chiffres clés** : revenus facturés, revenus confirmés, montant à facturer,
  heures de salle et valeur des salles prêtées aux services internes.
- **À traiter** : activités à facturer, brouillons, soumissions en attente et
  écarts avec le grand livre.
- **Graphiques** : revenus par mois comparés à l'année précédente, occupation
  des salles (jour et soir), départements et heures du personnel facturées ou
  non. Cliquer sur un mois, une salle ou un département filtre la page.
- **À facturer** : les activités passées sans facture, toutes périodes.
- **Analyse** : un tableau par mois, département ou catégorie de client.
- **Personnel** : temps et montants par poste et par employé.

Les définitions retenues (heures comptées, seuil du soir, statuts de
facturation, catégorie de client) sont décrites dans
[ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md#10-définitions-du-tableau-de-bord-à-faire-valider)
et restent à valider avec les services communautaires.

## Exports Excel

L'export du journal des activités ajoute, en options cochées par défaut :

- les colonnes catégorie de client, mois, heures réservées, jour ou soir et
  facturation ;
- les heures de début et de fin, à cocher ;
- deux feuilles : « PAR MOIS » (activités, heures de jour et de soir, heures
  facturées et non facturées, revenus par mois) et « PAR CATÉGORIE » (mêmes
  totaux par catégorie de client).

## Configuration initiale

Avant de créer des activités, il faut configurer les données de base dans
**Configuration** (Alt+5) :

- **Salles** : les espaces qui peuvent être réservés, avec leurs salles
  liées (réservées automatiquement avec la salle principale), le personnel
  et les frais associés.
- **Personnel** (salaires) : les postes et leurs taux horaires.
- **Services** : les prestations offertes et leurs tarifs.
- **Comptes** : le plan de comptes du grand livre utilisé pour la
  facturation et le rapprochement.
- **Taxes** : les taux de taxes applicables.

Les tarifs (salles, personnel, services) supportent un historique de taux
daté : on peut ajouter une nouvelle version de tarif avec une date d'entrée
en vigueur, sans perdre les taux précédents (utile pour les activités déjà
passées).

## Sauvegarde automatique et restauration

Dans la version en ligne, les données vivent dans la base partagée. Les
sauvegardes ci-dessous restent un filet de sécurité, gardé sur l'ordinateur.
C'est aussi par une sauvegarde JSON qu'on importe les données de l'ancienne
version, qui fonctionnait sans serveur (voir
[ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md), section 6).

L'application utilise la **File System Access API** du navigateur pour
sauvegarder automatiquement les données dans un fichier choisi par
l'utilisatrice. Cette API n'est disponible que sur **Chrome** et **Edge**
(pas sur Firefox ni Safari).

Dans la section **Sauvegarde** (Alt+6) :

1. Cliquer sur le bouton de connexion du fichier de sauvegarde automatique
   et choisir (ou créer) un fichier, par exemple
   `compta_marie_autosave.json`, sur un support fiable (disque local,
   OneDrive, clé USB, etc.).
2. Une fois connecté, l'application réécrit ce fichier automatiquement à
   chaque modification importante des données. Il n'y a rien d'autre à
   faire.
3. Il est recommandé de garder ce fichier sur un emplacement synchronisé
   (OneDrive, Google Drive, etc.) pour se protéger d'une panne de
   l'ordinateur.

### Restaurer une sauvegarde

En cas de problème (données corrompues, mauvaise manipulation, changement
d'ordinateur) :

1. Ouvrir l'application sur l'ordinateur où elle doit être restaurée.
2. Aller dans **Sauvegarde** (Alt+6).
3. Utiliser l'option de restauration à partir d'un fichier et sélectionner
   le fichier de sauvegarde (`compta_marie_autosave.json` ou un export
   manuel précédent).
4. Vérifier que les données affichées (salles, activités, personnel)
   correspondent à ce qui est attendu avant de continuer à travailler.

Il est aussi possible d'exporter manuellement les données en Excel depuis
cette section, pour un archivage ponctuel indépendant de la sauvegarde
automatique.

### Si le navigateur n'est pas supporté

Si l'application signale que la sauvegarde automatique n'est pas
disponible, c'est que le navigateur utilisé (Firefox, Safari) ne supporte
pas la File System Access API. Utiliser Chrome ou Edge pour bénéficier de
la sauvegarde automatique ; l'export manuel en Excel reste disponible dans
tous les cas comme filet de sécurité.

## Développement

```bash
npm install
npm run dev        # serveur de développement (http://localhost:5173)
npm run build       # build de production
npm test             # suite de tests
npm run test:coverage # couverture de tests
npm run typecheck    # vérification des types
npm run lint          # analyse statique
```

En développement seulement, l'écran de connexion propose un **mode local**.
Il ouvre l'application sur les données du navigateur (IndexedDB), sans compte
ni accès à Firebase, ce qui permet de travailler sur l'interface sans toucher
aux données réelles. Ce mode n'existe pas dans la version publiée.

Déploiement : `npm run deploy:hosting` (site) et `npm run deploy:rules` (règles
et index Firestore). Le site se déploie aussi automatiquement à chaque push sur
`main`, par GitHub Actions. Le secret nécessaire est décrit dans
[ACTIONS_FIREBASE.md](ACTIONS_FIREBASE.md).

Voir [test/SMOKE_TEST_CHECKLIST.md](test/SMOKE_TEST_CHECKLIST.md) pour la
liste de vérifications manuelles à effectuer avant de fusionner sur `main`.
