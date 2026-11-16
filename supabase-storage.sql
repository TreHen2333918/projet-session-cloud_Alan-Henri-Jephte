-- ============================================================
-- Équivalent Supabase de storage.rules — Ma collection d'objets
-- À exécuter dans : Supabase Dashboard > SQL Editor > Run
-- ============================================================
-- Règles pour l'expérimentation (sans authentification).

-- 1) Le bucket « collection » : public en lecture (les images s'affichent
--    par une URL publique), 5 Mo maximum, images seulement.
--    Ces deux limites remplacent request.resource.size et contentType.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('collection', 'collection', true, 5 * 1024 * 1024, array['image/*'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- 2) Le dossier « objets » : storage.foldername(name) découpe le chemin,
--    [1] = 'objets'. Sans authentification, les visiteurs ont le rôle « anon ».

-- Lister le dossier (bucket.list) demande une politique « select »,
-- même si le bucket est public.
drop policy if exists "collection : lecture ouverte" on storage.objects;
create policy "collection : lecture ouverte"
on storage.objects for select
to anon, authenticated
using (bucket_id = 'collection' and (storage.foldername(name))[1] = 'objets');

drop policy if exists "collection : ajout ouvert" on storage.objects;
create policy "collection : ajout ouvert"
on storage.objects for insert
to anon, authenticated
with check (bucket_id = 'collection' and (storage.foldername(name))[1] = 'objets');

-- Remplacer un fichier du même nom (upsert) demande aussi « update ».
drop policy if exists "collection : remplacement ouvert" on storage.objects;
create policy "collection : remplacement ouvert"
on storage.objects for update
to anon, authenticated
using (bucket_id = 'collection' and (storage.foldername(name))[1] = 'objets')
with check (bucket_id = 'collection' and (storage.foldername(name))[1] = 'objets');

-- Tout le reste est refusé : aucune politique « delete », et rien hors
-- du dossier « objets » (RLS est déjà activé sur storage.objects).
