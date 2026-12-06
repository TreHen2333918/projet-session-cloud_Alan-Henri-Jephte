-- ============================================================================================
-- Pièces jointes d'Outil Marie : bucket Supabase Storage « pieces-jointes »
-- À exécuter une fois dans : Supabase > SQL Editor > New query > Run (voir ACTIONS_SUPABASE.md).
--
-- Les données de l'application restent dans Firestore ; Supabase ne garde que les fichiers
-- (soumissions, contrats, formulaires PDF, pièces justificatives). L'application envoie le jeton
-- de la connexion Firebase : Supabase le vérifie grâce à l'intégration « Third-party Auth >
-- Firebase » (projet projet-final-cloud), puis les règles ci-dessous n'acceptent que les comptes
-- courriel + mot de passe de ce projet, comme firestore.rules. Personne d'autre, clé publique
-- comprise, ne peut lister, lire, ajouter ni supprimer un fichier.
--
-- Le script peut être relancé sans risque (il remplace les règles du même nom).
-- ============================================================================================

-- 1) Bucket privé (aucune URL publique), 25 Mo par fichier, tous types de fichiers.
insert into storage.buckets (id, name, public, file_size_limit)
values ('pieces-jointes', 'pieces-jointes', false, 25 * 1024 * 1024)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

-- 2) Règles d'accès. La condition est répétée dans chaque règle :
--    - le jeton vient du projet Firebase projet-final-cloud (émetteur et audience) ;
--    - la personne s'est connectée par courriel et mot de passe (pas de connexion anonyme) ;
--    - le fichier est dans le bucket pieces-jointes, sous le dossier « activites/ ».
--    Les rôles anon et authenticated sont tous deux nommés : un jeton Firebase sans revendication
--    « role » est traité comme anon, mais il doit quand même passer la vérification Firebase.

drop policy if exists "pieces-jointes : lecture par l'équipe" on storage.objects;
create policy "pieces-jointes : lecture par l'équipe"
on storage.objects for select
to anon, authenticated
using (
  bucket_id = 'pieces-jointes'
  and (storage.foldername(name))[1] = 'activites'
  and coalesce(auth.jwt() ->> 'iss', '') = 'https://securetoken.google.com/projet-final-cloud'
  and coalesce(auth.jwt() ->> 'aud', '') = 'projet-final-cloud'
  and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') = 'password'
);

drop policy if exists "pieces-jointes : ajout par l'équipe" on storage.objects;
create policy "pieces-jointes : ajout par l'équipe"
on storage.objects for insert
to anon, authenticated
with check (
  bucket_id = 'pieces-jointes'
  and (storage.foldername(name))[1] = 'activites'
  and coalesce(auth.jwt() ->> 'iss', '') = 'https://securetoken.google.com/projet-final-cloud'
  and coalesce(auth.jwt() ->> 'aud', '') = 'projet-final-cloud'
  and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') = 'password'
);

drop policy if exists "pieces-jointes : suppression par l'équipe" on storage.objects;
create policy "pieces-jointes : suppression par l'équipe"
on storage.objects for delete
to anon, authenticated
using (
  bucket_id = 'pieces-jointes'
  and (storage.foldername(name))[1] = 'activites'
  and coalesce(auth.jwt() ->> 'iss', '') = 'https://securetoken.google.com/projet-final-cloud'
  and coalesce(auth.jwt() ->> 'aud', '') = 'projet-final-cloud'
  and coalesce(auth.jwt() -> 'firebase' ->> 'sign_in_provider', '') = 'password'
);

-- Pas de règle « update » : l'application n'écrase jamais un fichier (chaque envoi a un nom unique).
