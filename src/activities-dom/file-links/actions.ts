/**
 * activities-dom/file-links/actions.ts - Soumission, contrat et formulaire PDF d'une activité :
 * choisir ou générer un fichier et le téléverser dans le stockage partagé (services/attachments.ts),
 * l'ouvrir, le retirer, et téléverser un ancien lien local (File System Access API) créé avant le
 * partage des pièces jointes.
 */
import { getActivityById } from "../../state/activities-repository.ts";
import { showToast } from "../../utils/utils.ts";
import { commitActivityPatch } from "../form.ts";
import { deriveActivityState } from "../activity-state.ts";
import { generateContractXlsx, generateSoumissionXlsx, sanitizeFilenamePart } from "../../services/contract-generator.ts";
import {
  uploadAttachment,
  downloadAttachment,
  deleteAttachments,
  attachmentErrorMessage,
  attachmentsUnavailableReason,
  type AttachmentFolder,
  type CloudFile
} from "../../services/attachments.ts";
import { idbGetFileLink } from "./db.ts";
import { renderFileLinkStatus, expandedXlsxPreviews } from "./status.ts";
import { pickFiles } from "../pick-files.ts";

type LinkKind = "submission" | "contract" | "form";

const FOLDERS: Record<LinkKind, AttachmentFolder> = { submission: "soumission", contract: "contrat", form: "formulaire" };

function today(): string {
  return new Date().toISOString().split("T")[0];
}

function rerender(activityId: string, kinds: LinkKind[]) {
  const updated = getActivityById(activityId);
  if (updated) kinds.forEach(k => renderFileLinkStatus(k, updated));
}

/** Téléverse `file`, l'attache à l'activité (en remplaçant le précédent) et retire l'ancien du stockage. */
async function attachFile(activityId: string, kind: LinkKind, file: File | Blob, fileName?: string): Promise<boolean> {
  const unavailable = attachmentsUnavailableReason();
  if (unavailable) {
    showToast(unavailable, "warning");
    return false;
  }
  showToast("Téléversement du fichier…", "info");
  let uploaded: CloudFile;
  try {
    uploaded = await uploadAttachment(activityId, FOLDERS[kind], file, fileName);
  } catch (e) {
    showToast("Le fichier n'a pas pu être téléversé : " + attachmentErrorMessage(e), "error", 8000);
    return false;
  }
  const previous = getActivityById(activityId)?.[kind]?.file;
  commitActivityPatch(activityId, (act: any) => {
    act[kind] = act[kind] || {};
    act[kind].file = uploaded;
    act[kind].file_link_id = "";
    if (kind === "submission" && !act.submission.generated_at) act.submission.generated_at = today();
    if (kind === "form") act.form.linked_at = today();
  });
  if (previous?.path && previous.path !== uploaded.path) void deleteAttachments([previous]);
  return true;
}

// Choisir un fichier sur l'ordinateur (ou le téléphone) et le partager avec l'équipe.
async function pickAndLinkFile(activityId: string, kind: LinkKind) {
  const [file] = await pickFiles({ accept: kind === "form" ? ".pdf,application/pdf" : "" });
  if (!file) return;
  if (kind === "form" && !file.name.toLowerCase().endsWith(".pdf") && file.type !== "application/pdf") {
    showToast("Le fichier sélectionné doit être un document PDF.", "error");
    return;
  }
  if (await attachFile(activityId, kind, file)) {
    showToast("Fichier ajouté et partagé avec l'équipe.", "success");
    rerender(activityId, [kind]);
  }
}

// Générer le contrat ou la soumission (xlsx), le téléverser et le télécharger aussi sur ce poste.
async function generateAndLinkFile(act: any, kind: "contract" | "submission") {
  const prefix = kind === "contract" ? "contrat" : "soumission";
  const dateStr = /^\d{4}-\d{2}-\d{2}$/.test(act.date_start || "") ? act.date_start.replace(/-/g, "_") : today().replace(/-/g, "_");
  const filename = `${prefix}_${dateStr}_${sanitizeFilenamePart(act.name)}.xlsx`;

  let result;
  try {
    result = kind === "contract" ? await generateContractXlsx(act) : await generateSoumissionXlsx(act);
  } catch (err: any) {
    showToast("Erreur lors de la génération : " + err.message, "error");
    return;
  }
  if (!result) return;

  downloadBlob(result.blob, filename);
  if (await attachFile(act.id, kind, result.blob, filename)) {
    showToast(kind === "contract" ? "Contrat généré, téléchargé et partagé avec l'équipe." : "Soumission générée, téléchargée et partagée avec l'équipe.", "success");
    rerender(act.id, [kind]);
  }
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Lit un ancien lien local (File System Access API) ; null avec un message si impossible ici. */
async function readLegacyLink(linkId: string): Promise<File | null> {
  const record = await idbGetFileLink(linkId).catch(() => null);
  if (!record) {
    showToast("Ce fichier a été lié sur un autre poste : il doit être téléversé depuis ce poste-là.", "warning", 8000);
    return null;
  }
  try {
    let perm = await record.handle.queryPermission({ mode: "read" });
    if (perm !== "granted") perm = await record.handle.requestPermission({ mode: "read" });
    if (perm !== "granted") {
      showToast("Permission refusée pour lire ce fichier.", "error");
      return null;
    }
    return await record.handle.getFile();
  } catch (e: any) {
    showToast("Impossible de lire le fichier local : " + e.message, "error");
    return null;
  }
}

// « Ouvrir » : télécharge le fichier partagé (ou lit l'ancien lien local) dans un nouvel onglet.
async function openLinkedFile(activityId: string, kind: LinkKind) {
  const info = getActivityById(activityId)?.[kind];
  // Opened before the download so the browser doesn't treat the new tab as an unrequested pop-up.
  const tab = window.open("", "_blank");
  let file: File | null = null;
  try {
    if (info?.file?.path) file = await downloadAttachment(info.file);
    else if (info?.file_link_id) file = await readLegacyLink(info.file_link_id);
  } catch (e) {
    showToast("Impossible d'ouvrir le fichier : " + attachmentErrorMessage(e), "error", 8000);
  }
  if (!file) {
    tab?.close();
    return;
  }
  const url = URL.createObjectURL(file);
  if (tab) tab.location.href = url;
  else downloadBlob(file, file.name);
  setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
}

// « Téléverser » un ancien lien local, pour que toute l'équipe ait accès au fichier.
async function uploadLegacyFile(activityId: string, kind: LinkKind) {
  const linkId = getActivityById(activityId)?.[kind]?.file_link_id;
  if (!linkId) return;
  const file = await readLegacyLink(linkId);
  if (!file) return;
  if (await attachFile(activityId, kind, file)) {
    showToast("Fichier téléversé : il est maintenant accessible à toute l'équipe.", "success");
    rerender(activityId, [kind]);
  }
}

async function unlinkFile(activityId: string, kind: LinkKind) {
  // Captured before the patch: the patch clears act[kind].file in place.
  const shared = getActivityById(activityId)?.[kind]?.file || null;
  if (shared?.path && !confirm(`Retirer « ${shared.name} » ? Le fichier sera supprimé pour toute l'équipe.`)) return;
  commitActivityPatch(activityId, (act: any) => {
    act[kind].file_link_id = "";
    act[kind].file = null;
    if (kind === "submission") {
      act.submission.generated_at = "";
      act.submission.sent_at = "";
    } else if (kind === "contract") {
      act.contract.approved_at = "";
    } else if (kind === "form") {
      act.form.linked_at = "";
    }
    act.state = deriveActivityState(act);
  });
  if (shared?.path) void deleteAttachments([shared]);
  if (kind === "submission" || kind === "contract") {
    expandedXlsxPreviews.delete(`${kind}:${activityId}`);
  }
  showToast("Le fichier a été retiré.", "success");
  rerender(activityId, kind === "form" ? ["form"] : ["submission", "contract"]);
}

/** Le fichier à prévisualiser : partagé (téléchargé) ou ancien lien local (sans redemander de permission). */
async function loadFileForPreview(info: any): Promise<{ file: File } | { needsPermission: { name: string; request: () => Promise<boolean> } } | null> {
  if (info?.file?.path) return { file: await downloadAttachment(info.file) };
  if (!info?.file_link_id) return null;
  const record = await idbGetFileLink(info.file_link_id).catch(() => null);
  if (!record) return null;
  const perm = await record.handle.queryPermission({ mode: "read" });
  if (perm === "granted") return { file: await record.handle.getFile() };
  return {
    needsPermission: {
      name: record.name,
      request: async () => (await record.handle.requestPermission({ mode: "read" })) === "granted"
    }
  };
}

export { pickAndLinkFile, generateAndLinkFile, openLinkedFile, unlinkFile, uploadLegacyFile, loadFileForPreview, downloadBlob };
