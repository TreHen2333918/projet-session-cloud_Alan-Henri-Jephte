/**
 * config.ts - Projet Supabase qui stocke les pièces jointes (Storage seulement : les données de
 * l'app restent dans Firestore).
 *
 * L'adresse et la clé publique (« anon » / « publishable ») viennent des variables Vite
 * VITE_SUPABASE_URL et VITE_SUPABASE_ANON_KEY : un fichier `.env.local` en développement (voir
 * `.env.example`), les variables du dépôt GitHub pour le déploiement. Comme la configuration
 * Firebase, ces valeurs ne sont pas secrètes : l'accès aux fichiers est contrôlé par les règles du
 * bucket (supabase/pieces-jointes.sql) et par le jeton de connexion Firebase.
 * Sans elles, l'app fonctionne normalement et la fiche d'activité indique que le stockage n'est
 * pas configuré.
 */
export const STORAGE_BUCKET = "pieces-jointes";

function env(name: string): string {
  try {
    return String((import.meta as any).env?.[name] || "").trim();
  } catch {
    return "";
  }
}

export const supabaseConfig = {
  url: env("VITE_SUPABASE_URL"),
  anonKey: env("VITE_SUPABASE_ANON_KEY")
};

export function isStorageConfigured(): boolean {
  return /^https:\/\//.test(supabaseConfig.url) && supabaseConfig.anonKey.length > 0;
}
