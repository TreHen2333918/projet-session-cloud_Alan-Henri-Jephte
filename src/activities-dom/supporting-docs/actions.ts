/**
 * activities-dom/supporting-docs/actions.ts - File System Access API workflows for linking a whole
 * folder of pièces justificatives to an activity: picking/relinking the folder, resolving its
 * handle (with permission re-check), recursively listing its files, previewing/downloading one,
 * writing dropped files into it (drag-and-drop upload, which upgrades the stored handle's
 * permission from read to readwrite on demand), and unlinking. Split out of index.ts, mirroring
 * file-links/actions.ts but for a directory instead of a single file.
 */
import { getActivityById } from "../../state/activities-repository.ts";
import { showToast } from "../../utils/utils.ts";
import { commitActivityPatch } from "../form-state-bar.ts";
import { idbGetSupportingDocsFolder } from "./db.ts";
import { renderSupportingDocsStatus } from "./status.ts";
import { openFilePreviewModal } from "../file-preview/dispatch.ts";
import {
  uploadAttachment,
  downloadAttachment,
  deleteAttachments,
  attachmentErrorMessage,
  attachmentsUnavailableReason,
  type CloudFile
} from "../../services/attachments.ts";

interface SupportingDocEntry {
  name: string;
  // Path of the sub-folder containing this file, relative to the linked root ("" for a file
  // directly inside it, "Factures/2026" for one nested two levels deep). Display-only — handle
  // and file already point at the right place regardless of nesting.
  relativePath: string;
  size: number;
  lastModified: number;
  handle: any;
  // Kept alongside the handle (rather than re-reading via getFile()) so status.ts can build an
  // image thumbnail without a second disk read of the same file.
  file: File;
}

// Resolves the stored handle for a link id and makes sure read permission is (still) granted,
// re-requesting it if needed. Returns null (no toast) if the link is missing or permission isn't
// granted — status.ts renders the "Autoriser l'accès" state instead.
async function resolveFolderHandle(linkId: string): Promise<{ handle: any; name: string } | null> {
  const record = await idbGetSupportingDocsFolder(linkId);
  if (!record) return null;

  let perm = await record.handle.queryPermission({ mode: "read" });
  if (perm !== "granted") perm = await record.handle.requestPermission({ mode: "read" });
  if (perm !== "granted") return null;

  return { handle: record.handle, name: record.name };
}

// Lists every file inside a folder handle, recursing into sub-folders (their contents are
// relevant pièces justificatives too — e.g. "Factures/2026/" — just tagged with relativePath so
// the UI can show where they live). Depth-limited so a symlink loop or an unexpectedly deep tree
// can't hang the drawer.
const MAX_RECURSION_DEPTH = 8;

async function listFolderEntries(handle: any, relativePath = "", depth = 0): Promise<SupportingDocEntry[]> {
  const entries: SupportingDocEntry[] = [];
  if (depth > MAX_RECURSION_DEPTH) return entries;

  for await (const child of handle.values()) {
    if (child.kind === "directory") {
      const childPath = relativePath ? `${relativePath}/${child.name}` : child.name;
      entries.push(...(await listFolderEntries(child, childPath, depth + 1)));
      continue;
    }
    const file = await child.getFile();
    entries.push({ name: file.name, relativePath, size: file.size, lastModified: file.lastModified, handle: child, file });
  }
  entries.sort((a, b) => (a.relativePath + "/" + a.name).localeCompare(b.relativePath + "/" + b.name, "fr"));
  return entries;
}

function unlinkFolder(activityId: string) {
  commitActivityPatch(activityId, (act: any) => {
    act.supporting_docs.folder_link_id = "";
    act.supporting_docs.linked_at = "";
  });
  showToast("Le lien vers le dossier a été retiré.", "success");
  const updated = getActivityById(activityId);
  if (updated) renderSupportingDocsStatus(updated);
}

export { resolveFolderHandle, listFolderEntries, unlinkFolder };
export type { SupportingDocEntry };

// --- Pièces justificatives partagées (Supabase Storage) ------------------------------------

/** Téléverse des fichiers et les ajoute aux pièces justificatives de l'activité. */
async function addSupportingDocs(activityId: string, files: File[]): Promise<{ added: number; failed: string[] }> {
  const unavailable = attachmentsUnavailableReason();
  if (unavailable) {
    showToast(unavailable, "warning");
    return { added: 0, failed: files.map(f => f.name) };
  }
  const uploaded: CloudFile[] = [];
  const failed: string[] = [];
  for (const file of files) {
    try {
      uploaded.push(await uploadAttachment(activityId, "justificatifs", file));
    } catch (e) {
      failed.push(`${file.name} (${attachmentErrorMessage(e)})`);
    }
  }
  if (uploaded.length > 0) {
    commitActivityPatch(activityId, (act: any) => {
      act.supporting_docs = act.supporting_docs || {};
      act.supporting_docs.files = [...(act.supporting_docs.files || []), ...uploaded];
      if (!act.supporting_docs.linked_at) act.supporting_docs.linked_at = new Date().toISOString().split("T")[0];
    });
  }
  return { added: uploaded.length, failed };
}

async function removeSupportingDoc(activityId: string, path: string) {
  const act = getActivityById(activityId);
  const target = (act?.supporting_docs?.files || []).find((f: CloudFile) => f.path === path);
  if (!target || !confirm(`Retirer « ${target.name} » ? Le fichier sera supprimé pour toute l'équipe.`)) return;
  commitActivityPatch(activityId, (a: any) => {
    a.supporting_docs.files = (a.supporting_docs.files || []).filter((f: CloudFile) => f.path !== path);
  });
  void deleteAttachments([target]);
  showToast("Fichier retiré.", "success");
  const updated = getActivityById(activityId);
  if (updated) renderSupportingDocsStatus(updated);
}

async function previewCloudDoc(cloudFile: CloudFile) {
  try {
    await openFilePreviewModal(await downloadAttachment(cloudFile));
  } catch (e) {
    showToast("Impossible d'afficher l'aperçu : " + attachmentErrorMessage(e), "error");
  }
}

async function downloadCloudDoc(cloudFile: CloudFile) {
  try {
    const file = await downloadAttachment(cloudFile);
    const url = URL.createObjectURL(file);
    const a = document.createElement("a");
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    showToast("Impossible d'ouvrir le fichier : " + attachmentErrorMessage(e), "error");
  }
}

async function downloadCloudDocsAsZip(zipName: string, cloudFiles: CloudFile[]) {
  if (cloudFiles.length === 0) return;
  try {
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    for (const cf of cloudFiles) zip.file(cf.name, await downloadAttachment(cf));
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${zipName}.zip`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (e) {
    showToast("Impossible de générer le fichier ZIP : " + attachmentErrorMessage(e), "error");
  }
}

/**
 * Téléverse tout le contenu de l'ancien dossier local lié, puis retire le lien : les fichiers sont
 * alors accessibles à toute l'équipe. Les sous-dossiers sont aplatis (leur chemin préfixe le nom).
 */
async function uploadLegacyFolder(activityId: string): Promise<void> {
  const linkId = getActivityById(activityId)?.supporting_docs?.folder_link_id;
  if (!linkId) return;
  const record = await idbGetSupportingDocsFolder(linkId).catch(() => null);
  if (!record) {
    showToast("Ce dossier a été lié sur un autre poste : il doit être téléversé depuis ce poste-là.", "warning", 8000);
    return;
  }
  const resolved = await resolveFolderHandle(linkId);
  if (!resolved) {
    showToast("Permission refusée pour lire ce dossier.", "error");
    return;
  }
  const entries = await listFolderEntries(resolved.handle);
  const files = entries.map(e => (e.relativePath ? new File([e.file], `${e.relativePath.replace(/\//g, "_")}_${e.name}`, { type: e.file.type }) : e.file));
  showToast(`Téléversement de ${files.length} fichier(s)…`, "info");
  const result = await addSupportingDocs(activityId, files);
  if (result.failed.length === 0) {
    commitActivityPatch(activityId, (a: any) => {
      a.supporting_docs.folder_link_id = "";
    });
    showToast(`${result.added} fichier(s) téléversé(s) : ils sont maintenant accessibles à toute l'équipe.`, "success");
  } else {
    showToast(`Échec du téléversement de : ${result.failed.join(", ")}. Le lien vers le dossier est conservé.`, "error", 10000);
  }
  const updated = getActivityById(activityId);
  if (updated) renderSupportingDocsStatus(updated);
}

export { addSupportingDocs, removeSupportingDoc, previewCloudDoc, downloadCloudDoc, downloadCloudDocsAsZip, uploadLegacyFolder };
