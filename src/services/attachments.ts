/**
 * attachments.ts - Pièces jointes partagées par l'équipe (soumission, contrat, formulaire PDF et
 * pièces justificatives d'une activité), rangées dans Supabase Storage.
 *
 * Le fichier lui-même va dans le bucket privé `pieces-jointes` ; l'activité (Firestore) ne garde
 * que sa description (CloudFile : chemin, nom, taille, auteur), donc tout le monde voit la même
 * liste et peut ouvrir les fichiers. Supabase accepte le jeton de la connexion Firebase
 * (« third-party auth ») : ses règles (supabase/pieces-jointes.sql) ne laissent passer que les
 * comptes courriel + mot de passe du projet Firebase, comme firestore.rules.
 *
 * Anciennes pièces jointes : avant, un fichier était un lien vers le disque du poste
 * (`file_link_id`, `folder_link_id`, File System Access API). Ces liens restent lisibles sur le
 * poste qui les a créés, le temps de les téléverser (boutons « Téléverser » des fiches).
 *
 * Ce module ne dépend ni de Firebase ni de Supabase : le backend et le jeton sont branchés au
 * démarrage de la session (AuthGate) ou par les tests (setAttachmentBackend).
 */
import { STORAGE_BUCKET, isStorageConfigured } from "./supabase/config.ts";

export interface CloudFile {
  /** Chemin dans le bucket, par exemple `activites/2627-015/contrat/1733400000000-a1b2-contrat.xlsx`. */
  path: string;
  name: string;
  size: number;
  type: string;
  uploaded_at: string;
  uploaded_by: string;
}

/** Ce que l'app demande au stockage ; l'implémentation Supabase est dans supabase/storage-backend.ts. */
export interface AttachmentBackend {
  upload(path: string, file: Blob, contentType: string): Promise<void>;
  download(path: string): Promise<Blob>;
  remove(paths: string[]): Promise<void>;
}

export type AttachmentFolder = "soumission" | "contrat" | "formulaire" | "justificatifs";

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;

let backend: AttachmentBackend | null = null;
let backendFactory: (() => Promise<AttachmentBackend>) | null = null;
let currentAuthor = "";

/** Branché par AuthGate une fois la personne connectée (null à la déconnexion). */
export function setAttachmentBackendFactory(factory: (() => Promise<AttachmentBackend>) | null, author = ""): void {
  backendFactory = factory;
  backend = null;
  currentAuthor = author;
}

/** Pour les tests : un backend en mémoire. */
export function setAttachmentBackend(next: AttachmentBackend | null, author = "test@exemple.ca"): void {
  backend = next;
  backendFactory = null;
  currentAuthor = author;
}

/**
 * Raison pour laquelle les pièces jointes ne sont pas disponibles, ou null si elles le sont.
 * Affichée telle quelle dans la fiche d'activité.
 */
export function attachmentsUnavailableReason(): string | null {
  if (backend) return null;
  if (!backendFactory) return "Connectez-vous pour consulter et ajouter les pièces jointes partagées.";
  if (!isStorageConfigured()) {
    return "Le stockage des pièces jointes n'est pas encore configuré (voir ACTIONS_SUPABASE.md).";
  }
  return null;
}

async function getBackend(): Promise<AttachmentBackend> {
  if (backend) return backend;
  const reason = attachmentsUnavailableReason();
  if (reason || !backendFactory) throw new Error(reason || "Stockage indisponible.");
  backend = await backendFactory();
  return backend;
}

/** Nom de fichier sûr pour un chemin de stockage : sans accents, espaces ni caractères spéciaux. */
export function safeStorageName(name: string): string {
  const cleaned = (name || "fichier")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^[_.]+|_+$/g, "");
  return (cleaned || "fichier").slice(0, 120);
}

function randomPart(): string {
  try {
    return crypto.randomUUID().slice(0, 8);
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

/** Chemin unique d'un nouveau fichier : deux envois du même nom ne s'écrasent jamais. */
export function buildAttachmentPath(activityId: string, folder: AttachmentFolder, fileName: string, now = Date.now()): string {
  return `activites/${safeStorageName(activityId)}/${folder}/${now}-${randomPart()}-${safeStorageName(fileName)}`;
}

/** Message français pour une erreur de stockage. */
export function attachmentErrorMessage(error: unknown): string {
  const raw = String((error as { message?: string })?.message || error || "");
  if (/not.?found|object not found|404/i.test(raw)) return "Le fichier n'existe plus sur le serveur (il a peut-être été retiré).";
  if (/row-level security|unauthori[sz]ed|403|401|jwt/i.test(raw)) {
    return "Accès refusé par le stockage des pièces jointes (configuration Supabase à vérifier, voir ACTIONS_SUPABASE.md).";
  }
  if (/payload too large|maximum allowed size|413/i.test(raw)) return "Fichier trop volumineux (25 Mo au maximum).";
  if (/failed to fetch|network/i.test(raw)) return "Connexion Internet indisponible. Réessayez une fois le réseau revenu.";
  return raw || "Erreur inconnue.";
}

export async function uploadAttachment(activityId: string, folder: AttachmentFolder, file: File | Blob, fileName?: string): Promise<CloudFile> {
  const name = fileName || (file as File).name || "fichier";
  if (file.size > MAX_ATTACHMENT_BYTES) throw new Error("Fichier trop volumineux (25 Mo au maximum).");
  const store = await getBackend();
  const path = buildAttachmentPath(activityId, folder, name);
  const type = file.type || "application/octet-stream";
  await store.upload(path, file, type);
  return {
    path,
    name,
    size: file.size,
    type,
    uploaded_at: new Date().toISOString(),
    uploaded_by: currentAuthor
  };
}

export async function downloadAttachment(cloudFile: CloudFile): Promise<File> {
  const store = await getBackend();
  const blob = await store.download(cloudFile.path);
  return new File([blob], cloudFile.name, { type: cloudFile.type || blob.type, lastModified: Date.parse(cloudFile.uploaded_at) || Date.now() });
}

/** Retire des fichiers du stockage. Les erreurs sont avalées : un fichier déjà absent n'empêche rien. */
export async function deleteAttachments(cloudFiles: Array<CloudFile | null | undefined>): Promise<void> {
  const paths = cloudFiles.filter((f): f is CloudFile => !!f?.path).map(f => f.path);
  if (paths.length === 0) return;
  try {
    const store = await getBackend();
    await store.remove(paths);
  } catch (e) {
    console.warn("Pièce jointe non retirée du stockage", e);
  }
}

/** Une soumission, un contrat ou un formulaire a-t-il un fichier (partagé ou ancien lien local) ? */
export function hasAttachedFile(info: { file?: CloudFile | null; file_link_id?: string } | null | undefined): boolean {
  return !!(info?.file?.path || info?.file_link_id);
}

export { STORAGE_BUCKET };
