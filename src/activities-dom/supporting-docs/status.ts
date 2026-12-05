/**
 * activities-dom/supporting-docs/status.ts - Les pièces justificatives d'une activité : liste des
 * fichiers partagés (Supabase Storage, décrits dans act.supporting_docs.files), recherche et tri,
 * ajout par bouton ou glisser-déposer, aperçu, téléchargement (un fichier ou tout en ZIP) et retrait.
 *
 * Un ancien dossier lié sur le disque du poste (folder_link_id, File System Access API) est signalé
 * par un bandeau « à téléverser » : sur le poste qui l'a lié, un bouton envoie tout son contenu.
 */
import { escapeHtml, showToast } from "../../utils/utils.ts";
import {
  addSupportingDocs,
  removeSupportingDoc,
  previewCloudDoc,
  downloadCloudDoc,
  downloadCloudDocsAsZip,
  uploadLegacyFolder,
  unlinkFolder
} from "./actions.ts";
import { attachmentsUnavailableReason, type CloudFile } from "../../services/attachments.ts";
import { pickFiles } from "../pick-files.ts";
import { getActivityById } from "../../state/activities-repository.ts";

const SUPPORTING_DOCS_CONTAINER_ID = "supporting-docs-status";

type SortKey = "name-asc" | "name-desc" | "date-desc" | "date-asc" | "size-desc" | "size-asc";

function formatFileSizeInline(bytes: number): string {
  if (bytes < 1024) return bytes + " o";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " Ko";
  return (bytes / (1024 * 1024)).toFixed(1) + " Mo";
}

function filterAndSortFiles(files: CloudFile[], query: string, sortKey: SortKey): CloudFile[] {
  const q = query.trim().toLowerCase();
  const filtered = q ? files.filter(f => f.name.toLowerCase().includes(q)) : files.slice();
  const [field, dir] = sortKey.split("-") as ["name" | "date" | "size", "asc" | "desc"];
  filtered.sort((a, b) => {
    let cmp: number;
    if (field === "date") cmp = (a.uploaded_at || "").localeCompare(b.uploaded_at || "");
    else if (field === "size") cmp = a.size - b.size;
    else cmp = a.name.localeCompare(b.name, "fr");
    return dir === "desc" ? -cmp : cmp;
  });
  return filtered;
}

function renderFileList(mount: HTMLElement, act: any, files: CloudFile[], query: string, sortKey: SortKey): void {
  const visible = filterAndSortFiles(files, query, sortKey);
  if (files.length === 0) {
    mount.innerHTML = `<div style="color: var(--text-muted); margin-top: 8px;">Aucune pièce justificative pour le moment.</div>`;
    return;
  }
  if (visible.length === 0) {
    mount.innerHTML = `<div style="color: var(--text-muted); margin-top: 8px;">Aucun fichier ne correspond à la recherche.</div>`;
    return;
  }
  mount.innerHTML = `
    <ul class="supporting-docs-list">
      ${visible
        .map((f, i) => {
          const date = f.uploaded_at ? new Date(f.uploaded_at).toLocaleDateString("fr-CA") : "";
          const meta = [formatFileSizeInline(f.size), date, f.uploaded_by].filter(Boolean).join(", ");
          return `
        <li>
          <span>${escapeHtml(f.name)}</span>
          <span class="supporting-docs-meta">${escapeHtml(meta)}</span>
          <button type="button" class="btn btn-secondary" data-supporting-doc-preview-idx="${i}" style="padding: 4px 10px; font-size: 0.8rem;">Aperçu</button>
          <button type="button" class="btn btn-secondary" data-supporting-doc-download-idx="${i}" style="padding: 4px 10px; font-size: 0.8rem;">Télécharger</button>
          <button type="button" class="btn btn-danger" data-supporting-doc-remove-idx="${i}" style="padding: 4px 10px; font-size: 0.8rem;" aria-label="Retirer ${escapeHtml(f.name)}">Retirer</button>
        </li>`;
        })
        .join("")}
    </ul>
  `;
  const wire = (attr: string, fn: (f: CloudFile) => void) =>
    mount.querySelectorAll(`[${attr}]`).forEach(btn => {
      const idx = Number(btn.getAttribute(attr));
      btn.addEventListener("click", () => fn(visible[idx]));
    });
  wire("data-supporting-doc-preview-idx", f => previewCloudDoc(f));
  wire("data-supporting-doc-download-idx", f => downloadCloudDoc(f));
  wire("data-supporting-doc-remove-idx", f => removeSupportingDoc(act.id, f.path));
}

async function uploadAndRefresh(act: any, files: File[], status: HTMLElement) {
  if (files.length === 0) return;
  const label = status.textContent;
  status.textContent = `Téléversement de ${files.length} fichier(s)…`;
  const result = await addSupportingDocs(act.id, files);
  status.textContent = label;
  if (result.added > 0) showToast(`${result.added} fichier(s) ajouté(s) et partagé(s) avec l'équipe.`, "success");
  if (result.failed.length > 0) showToast(`Échec de l'ajout de : ${result.failed.join(", ")}`, "error", 10000);
  if (result.added > 0) renderSupportingDocsStatus(getActivityById(act.id) || act);
}

function legacyBannerHtml(act: any): string {
  if (!act.supporting_docs?.folder_link_id) return "";
  return `
    <div class="supporting-docs-legacy" style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 12px;">
      <span class="badge badge-warning">Dossier local, à téléverser</span>
      <span style="color: var(--text-muted); font-size: 0.85rem;">Un dossier de ce poste était lié à l'activité. Téléversez-le pour que l'équipe y ait accès.</span>
      <button type="button" class="btn btn-primary" id="supporting-docs-upload-legacy-btn" style="padding: 6px 12px; font-size: 0.85rem;">Téléverser le dossier</button>
      <button type="button" class="btn btn-secondary" id="supporting-docs-unlink-btn" style="padding: 6px 12px; font-size: 0.85rem;">Oublier ce dossier</button>
    </div>`;
}

// Renders the pièces justificatives of the given activity into #supporting-docs-status.
async function renderSupportingDocsStatus(act: any): Promise<void> {
  const container = document.getElementById(SUPPORTING_DOCS_CONTAINER_ID);
  if (!container) return;

  const files: CloudFile[] = Array.isArray(act.supporting_docs?.files) ? act.supporting_docs.files : [];
  const unavailable = attachmentsUnavailableReason();

  container.innerHTML = `
    ${legacyBannerHtml(act)}
    <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
      <button type="button" class="btn btn-secondary" id="supporting-docs-add-btn" style="padding: 6px 12px; font-size: 0.85rem;"${unavailable ? " disabled" : ""}>Ajouter des fichiers</button>
      ${files.length > 0 ? `<button type="button" class="btn btn-secondary" id="supporting-docs-download-all-btn" style="padding: 6px 12px; font-size: 0.85rem;">Télécharger tout (ZIP)</button>` : ""}
      ${unavailable ? `<span style="color: var(--text-muted); font-size: 0.85rem;">${escapeHtml(unavailable)}</span>` : ""}
    </div>
    ${
      files.length > 0
        ? `<div class="supporting-docs-toolbar">
      <input type="search" id="supporting-docs-search" class="supporting-docs-search" placeholder="Rechercher un fichier..." aria-label="Rechercher un fichier" />
      <select id="supporting-docs-sort" class="supporting-docs-sort" aria-label="Trier les fichiers">
        <option value="name-asc">Nom (A → Z)</option>
        <option value="name-desc">Nom (Z → A)</option>
        <option value="date-desc">Date (récent d'abord)</option>
        <option value="date-asc">Date (ancien d'abord)</option>
        <option value="size-desc">Taille (plus gros d'abord)</option>
        <option value="size-asc">Taille (plus petit d'abord)</option>
      </select>
    </div>`
        : ""
    }
    ${unavailable ? "" : `<div id="supporting-docs-dropzone" class="supporting-docs-dropzone">Glissez-déposez des fichiers ici pour les ajouter</div>`}
    <div id="supporting-docs-list-mount"></div>
  `;

  container.querySelector("#supporting-docs-upload-legacy-btn")?.addEventListener("click", () => uploadLegacyFolder(act.id));
  container.querySelector("#supporting-docs-unlink-btn")?.addEventListener("click", () => {
    if (confirm("Oublier le lien vers le dossier local ? Les fichiers restent sur ce poste mais ne seront pas partagés.")) unlinkFolder(act.id);
  });
  container
    .querySelector("#supporting-docs-download-all-btn")
    ?.addEventListener("click", () => downloadCloudDocsAsZip(`pieces_justificatives_${act.id}`, files));

  const dropzone = container.querySelector("#supporting-docs-dropzone") as HTMLElement | null;
  container.querySelector("#supporting-docs-add-btn")?.addEventListener("click", async () => {
    const picked = await pickFiles({ multiple: true });
    if (dropzone) await uploadAndRefresh(act, picked, dropzone);
  });
  if (dropzone) {
    dropzone.addEventListener("dragover", e => {
      e.preventDefault();
      dropzone.classList.add("drag-active");
    });
    dropzone.addEventListener("dragleave", () => dropzone.classList.remove("drag-active"));
    dropzone.addEventListener("drop", e => {
      e.preventDefault();
      dropzone.classList.remove("drag-active");
      void uploadAndRefresh(act, Array.from(e.dataTransfer?.files || []), dropzone);
    });
  }

  const listMount = container.querySelector("#supporting-docs-list-mount") as HTMLElement;
  const searchInput = container.querySelector("#supporting-docs-search") as HTMLInputElement | null;
  const sortSelect = container.querySelector("#supporting-docs-sort") as HTMLSelectElement | null;
  const rerenderList = () => renderFileList(listMount, act, files, searchInput?.value || "", (sortSelect?.value as SortKey) || "name-asc");
  searchInput?.addEventListener("input", rerenderList);
  sortSelect?.addEventListener("change", rerenderList);
  rerenderList();
}

export { renderSupportingDocsStatus };
