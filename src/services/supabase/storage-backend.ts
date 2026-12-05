/**
 * storage-backend.ts - Implémentation Supabase Storage de l'AttachmentBackend (services/attachments.ts).
 *
 * Le client Supabase est créé avec `accessToken` : chaque requête porte le jeton d'identité de la
 * connexion Firebase (renouvelé automatiquement par le SDK Firebase). Supabase le vérifie grâce à
 * l'intégration « Third-party Auth > Firebase » de son tableau de bord (ACTIONS_SUPABASE.md).
 * Importé dynamiquement, pour ne pas charger supabase-js avant la première pièce jointe.
 */
import { createClient } from "@supabase/supabase-js";
import type { AttachmentBackend } from "../attachments.ts";
import { STORAGE_BUCKET, supabaseConfig } from "./config.ts";

export function createSupabaseStorageBackend(getIdToken: () => Promise<string | null>): AttachmentBackend {
  const client = createClient(supabaseConfig.url, supabaseConfig.anonKey, { accessToken: getIdToken });
  const bucket = () => client.storage.from(STORAGE_BUCKET);
  return {
    async upload(path, file, contentType) {
      const { error } = await bucket().upload(path, file, { contentType, upsert: false, cacheControl: "3600" });
      if (error) throw error;
    },
    async download(path) {
      const { data, error } = await bucket().download(path);
      if (error || !data) throw error || new Error("Fichier introuvable");
      return data;
    },
    async remove(paths) {
      const { error } = await bucket().remove(paths);
      if (error) throw error;
    }
  };
}
