-- ============================================================================================
-- Pièces jointes d'Outil Marie : bucket Supabase Storage « pieces-jointes »
-- À exécuter une fois dans : Supabase > SQL Editor > New query > Run (voir ACTIONS_SUPABASE.md).
--
-- Les données de l'application restent dans Firestore ; Supabase ne garde que les fichiers
-- (soumissions, contrats, formulaires PDF, pièces justificatives). L'application envoie le jeton
-- de la connexion Firebase : Supabase le vérifie grâce à l'intégration « Third-party Auth >
-- Firebase » (projet projet-final-cloud), puis les règles ci-dessous n'acceptent que les comptes
-- courriel + mot de passe de ce projet inscrits dans la table public.membres, qui reprend la
-- collection « members » de Firestore. Personne d'autre, clé publique comprise, ne peut lister, lire,
-- ajouter ni supprimer un fichier.
--
-- Le script peut être relancé sans risque (il remplace les règles du même nom).
-- ============================================================================================

-- 1) Bucket privé (aucune URL publique), 25 Mo par fichier, tous types de fichiers.
insert into storage.buckets (id, name, public, file_size_limit)
values ('pieces-jointes', 'pieces-jointes', false, 25 * 1024 * 1024)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

-- 2) Membres de l'équipe : une ligne par document « members » de Firestore (même UID, même rôle).
--    Supabase ne peut pas lire Firestore, donc cette liste se tient à jour à la main, par exemple :
--      insert into public.membres (uid, role) values ('UID_FIREBASE', 'full_access');
--    La table n'a aucune règle : seul le tableau de bord Supabase peut la lire et la modifier.
create table if not exists public.membres (
  uid text primary key,
  role text not null check (role in ('full_access', 'dashboard_only'))
);
alter table public.membres enable row level security;
revoke all on public.membres from anon, authenticated;

-- Le compte qui fait la requête a-t-il l'accès complet ? Les pièces jointes se consultent dans les
-- fiches d'activité, que le rôle « dashboard_only » ne voit pas.
create or replace function public.est_membre()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.membres
    where uid = (auth.jwt() ->> 'sub') and role = 'full_access'
  );
$$;
grant execute on function public.est_membre() to anon, authenticated;

-- 3) Règles d'accès. La condition est répétée dans chaque règle :
--    - le jeton vient du projet Firebase projet-final-cloud (émetteur et audience) ;
--    - la personne s'est connectée par courriel et mot de passe (pas de connexion anonyme) ;
--    - cette personne est membre de l'équipe (étape 2) ;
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
  and public.est_membre()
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
  and public.est_membre()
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
  and public.est_membre()
);

-- Pas de règle « update » : l'application n'écrase jamais un fichier (chaque envoi a un nom unique).
