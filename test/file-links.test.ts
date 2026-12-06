import test from "node:test";
import assert from "node:assert/strict";
import "./indexeddb-mock.ts";
import { dom } from "./dom-mock.ts";

test.after(() => dom.window.close());

import { renderFileLinkStatus, pickAndLinkFile, uploadLegacyFile, idbSetFileLink, idbGetFileLink, renderPdfPreview, renderXlsxPreview } from "../src/activities-dom/file-links/index.ts";
import { unlinkFile } from "../src/activities-dom/file-links/actions.ts";
import { setAttachmentBackend, type AttachmentBackend } from "../src/services/attachments.ts";
import { setFilePicker } from "../src/activities-dom/pick-files.ts";
import { setAppState } from "../src/state/state.ts";
import { getActivityById as getActivityByIdTyped } from "../src/state/activities-repository.ts";

const getActivityById = (id: string): any => getActivityByIdTyped(id);

/** Stockage en mémoire, qui note chaque appel. */
function memoryBackend(): AttachmentBackend & { files: Map<string, Blob>; removed: string[] } {
  const files = new Map<string, Blob>();
  const removed: string[] = [];
  return {
    files,
    removed,
    async upload(path, file) {
      files.set(path, file);
    },
    async download(path) {
      const blob = files.get(path);
      if (!blob) throw new Error("Object not found");
      return blob;
    },
    async remove(paths) {
      paths.forEach(p => {
        removed.push(p);
        files.delete(p);
      });
    }
  };
}

function useActivity(act: any) {
  setAppState({ activities: [act], settings: {}, favorites: [] } as any);
}

function makeActivity(overrides: any = {}) {
  return {
    id: "act-1",
    name: "Activité test",
    submission: { file_link_id: "", generated_at: "", sent_at: "" },
    contract: { file_link_id: "", approved_at: "" },
    form: { file_link_id: "", linked_at: "" },
    ...overrides
  };
}

function setupContainer(kind: "submission" | "contract" | "form") {
  const id = kind === "submission" ? "submission-file-status" : kind === "contract" ? "contract-file-status" : "form-file-status";
  document.body.innerHTML = `
    <div id="${id}"></div>
    <div id="submission-xlsx-preview"></div>
    <div id="contract-xlsx-preview"></div>
    <div id="form-pdf-preview"></div>
    <div id="activity-state-bar"></div>
    <input id="form-activity-internal-id" value="" />
    <table><tbody id="activities-table-body"></tbody></table>
    <div id="activities-empty-placeholder"></div>
    <button id="activities-reset-filters-btn"></button>
  `;
  return document.getElementById(id)!;
}

test("idbSetFileLink / idbGetFileLink round-trip a file handle record through IndexedDB", async () => {
  const record = { handle: { name: "contrat.xlsx", kind: "file" }, name: "contrat.xlsx" };
  await idbSetFileLink("link-1", record);
  const fetched = await idbGetFileLink("link-1");
  assert.deepEqual(fetched, record);
});

test("idbGetFileLink returns null for an id that was never linked", async () => {
  const fetched = await idbGetFileLink("never-linked");
  assert.equal(fetched, null);
});

test("renderFileLinkStatus (submission, unlinked) shows the 'no file' label and only the link/generate/mark-submitted actions", () => {
  const container = setupContainer("submission");
  renderFileLinkStatus("submission", makeActivity());

  assert.match(container.innerHTML, /Aucun fichier/);
  assert.ok(container.querySelector("#submission-link-file-btn"));
  assert.ok(container.querySelector("#submission-generate-btn"));
  assert.equal(container.querySelector("#submission-open-file-btn"), null);
  assert.equal(container.querySelector("#submission-unlink-file-btn"), null);
  const markBtn = container.querySelector("#mark-submitted-btn")!;
  assert.match(markBtn.textContent!, /Marquer comme Soumise au client/);
  assert.equal(markBtn.className.includes("btn-primary"), true);
});

test("renderFileLinkStatus (submission, linked + sent) shows open/unlink actions and the 'cancel' state on the mark button", () => {
  const container = setupContainer("submission");
  renderFileLinkStatus(
    "submission",
    makeActivity({ submission: { file_link_id: "link-1", generated_at: "2025-08-01", sent_at: "2025-08-02" } })
  );

  // An old local link (File System Access API) is flagged for upload.
  assert.match(container.innerHTML, /Fichier local, à téléverser/);
  assert.ok(container.querySelector("#submission-upload-legacy-btn"));
  assert.ok(container.querySelector("#submission-open-file-btn"));
  assert.ok(container.querySelector("#submission-unlink-file-btn"));
  assert.ok(container.querySelector("#submission-toggle-preview-btn"));
  const markBtn = container.querySelector("#mark-submitted-btn")!;
  assert.match(markBtn.textContent!, /Annuler Soumise au client/);
  assert.equal(markBtn.className.includes("btn-secondary"), true);
});

test("renderFileLinkStatus (contract, linked + approved) shows the 'cancel approved' state and no generate-submission button", () => {
  const container = setupContainer("contract");
  renderFileLinkStatus("contract", makeActivity({ contract: { file_link_id: "link-1", approved_at: "2025-08-02" } }));

  assert.ok(container.querySelector("#contract-generate-btn"));
  assert.equal(container.querySelector("#submission-generate-btn"), null);
  const markBtn = container.querySelector("#mark-approved-btn")!;
  assert.match(markBtn.textContent!, /Annuler Approuvée/);
});

test("renderFileLinkStatus (form, unlinked) has no state-transition button and no preview-toggle button", () => {
  const container = setupContainer("form");
  renderFileLinkStatus("form", makeActivity());

  assert.equal(container.querySelector("#mark-submitted-btn"), null);
  assert.equal(container.querySelector("#mark-approved-btn"), null);
  assert.equal(container.querySelector("#form-toggle-preview-btn"), null);
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /Aucun formulaire PDF lié/);
});

test("renderFileLinkStatus shows a shared file with its name and no upload button", () => {
  setAttachmentBackend(memoryBackend());
  const container = setupContainer("contract");
  const file = { path: "activites/act-1/contrat/1-x-contrat.xlsx", name: "contrat.xlsx", size: 10, type: "", uploaded_at: "2026-12-01T10:00:00Z", uploaded_by: "a@b.ca" };
  renderFileLinkStatus("contract", makeActivity({ contract: { file_link_id: "", file, approved_at: "" } }));

  assert.match(container.innerHTML, /Fichier partagé : contrat\.xlsx/);
  assert.equal(container.querySelector("#contract-upload-legacy-btn"), null);
  assert.ok(container.querySelector("#contract-open-file-btn"));
});

test("renderFileLinkStatus disables adding a file and says why when storage is unavailable", () => {
  setAttachmentBackend(null);
  const container = setupContainer("form");
  renderFileLinkStatus("form", makeActivity());

  assert.equal((container.querySelector("#form-link-file-btn") as HTMLButtonElement).disabled, true);
  assert.match(container.innerHTML, /Connectez-vous/);
});

test("pickAndLinkFile uploads the chosen PDF and stores its description on the activity", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend, "marie@exemple.ca");
  useActivity(makeActivity({ form: { file_link_id: "old-local", linked_at: "" } }));
  setFilePicker(async () => [new File(["%PDF"], "Formulaire réservation.pdf", { type: "application/pdf" })]);
  setupContainer("form");

  await pickAndLinkFile("act-1", "form");

  const act = getActivityById("act-1");
  assert.match(act.form.file.path, /^activites\/act-1\/formulaire\/\d+-[a-z0-9-]+-Formulaire_reservation\.pdf$/);
  assert.equal(act.form.file.name, "Formulaire réservation.pdf");
  assert.equal(act.form.file.uploaded_by, "marie@exemple.ca");
  assert.equal(act.form.file_link_id, "");
  assert.ok(act.form.linked_at);
  assert.equal(backend.files.size, 1);
  setFilePicker(null);
});

test("pickAndLinkFile rejects a non-PDF file for the 'form' kind without uploading it", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  useActivity(makeActivity());
  setFilePicker(async () => [new File(["x"], "contrat.xlsx")]);

  await pickAndLinkFile("act-1", "form");

  assert.equal(backend.files.size, 0);
  assert.equal(getActivityById("act-1").form.file, undefined);
  setFilePicker(null);
});

test("pickAndLinkFile does nothing when the picker is cancelled or storage is unavailable", async () => {
  setAttachmentBackend(null);
  useActivity(makeActivity());
  setFilePicker(async () => [new File(["x"], "contrat.xlsx")]);
  await assert.doesNotReject(pickAndLinkFile("act-1", "contract"));
  assert.equal(getActivityById("act-1").contract.file, undefined);

  setAttachmentBackend(memoryBackend());
  setFilePicker(async () => []);
  await pickAndLinkFile("act-1", "contract");
  assert.equal(getActivityById("act-1").contract.file, undefined);
  setFilePicker(null);
});

test("replacing a shared file removes the previous one from storage", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  useActivity(makeActivity());
  setupContainer("contract");
  setFilePicker(async () => [new File(["v1"], "contrat-v1.xlsx")]);
  await pickAndLinkFile("act-1", "contract");
  const first = getActivityById("act-1").contract.file.path;

  setFilePicker(async () => [new File(["v2"], "contrat-v2.xlsx")]);
  await pickAndLinkFile("act-1", "contract");
  await new Promise(r => setTimeout(r, 0));

  assert.equal(getActivityById("act-1").contract.file.name, "contrat-v2.xlsx");
  assert.deepEqual(backend.removed, [first]);
  setFilePicker(null);
});

test("unlinkFile asks first, then deletes the shared file for everyone", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  const file = { path: "activites/act-1/formulaire/1-x-f.pdf", name: "f.pdf", size: 1, type: "application/pdf", uploaded_at: "", uploaded_by: "" };
  backend.files.set(file.path, new Blob(["x"]));
  useActivity(makeActivity({ form: { file_link_id: "", file, linked_at: "2026-12-01" } }));
  setupContainer("form");

  (window as any).confirm = () => false;
  await unlinkFile("act-1", "form");
  assert.equal(getActivityById("act-1").form.file.path, file.path);

  (window as any).confirm = () => true;
  await unlinkFile("act-1", "form");
  await new Promise(r => setTimeout(r, 0));
  assert.equal(getActivityById("act-1").form.file, null);
  assert.deepEqual(backend.removed, [file.path]);
});

test("uploadLegacyFile sends an old local link to the shared storage and clears the link", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  await idbSetFileLink("legacy-1", {
    name: "soumission.xlsx",
    handle: { queryPermission: async () => "granted", getFile: async () => new File(["x"], "soumission.xlsx") }
  });
  useActivity(makeActivity({ submission: { file_link_id: "legacy-1", generated_at: "2026-11-01", sent_at: "" } }));
  setupContainer("submission");

  await uploadLegacyFile("act-1", "submission");

  const act = getActivityById("act-1");
  assert.equal(act.submission.file_link_id, "");
  assert.equal(act.submission.file.name, "soumission.xlsx");
  assert.equal(act.submission.generated_at, "2026-11-01");
  assert.equal(backend.files.size, 1);
});

test("uploadLegacyFile leaves the link alone when it was made on another computer", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  useActivity(makeActivity({ contract: { file_link_id: "from-another-pc", approved_at: "" } }));

  await uploadLegacyFile("act-1", "contract");

  assert.equal(getActivityById("act-1").contract.file_link_id, "from-another-pc");
  assert.equal(backend.files.size, 0);
  assert.equal(await idbGetFileLink("from-another-pc"), null);
});

test("renderPdfPreview explains when a shared file can no longer be downloaded", async () => {
  setAttachmentBackend(memoryBackend());
  setupContainer("form");
  const file = { path: "activites/act-1/formulaire/gone.pdf", name: "gone.pdf", size: 1, type: "application/pdf", uploaded_at: "", uploaded_by: "" };
  await renderPdfPreview(makeActivity({ form: { file_link_id: "", file } }));
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /n'existe plus sur le serveur/);
});

test("renderPdfPreview shows empty message when no form is linked", async () => {
  setupContainer("form");
  await renderPdfPreview(makeActivity({ form: { file_link_id: "" } }));
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /Aucun formulaire PDF lié/);
});

test("renderPdfPreview shows error when linked record is not found in IndexedDB", async () => {
  setupContainer("form");
  await renderPdfPreview(makeActivity({ form: { file_link_id: "non-existent" } }));
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /lié sur un autre poste/);
});

test("renderPdfPreview shows permission request when read permission is not granted", async () => {
  setupContainer("form");
  const mockHandle = {
    queryPermission: async () => "prompt",
    requestPermission: async () => "denied"
  };
  await idbSetFileLink("link-prompt-pdf", { name: "test.pdf", handle: mockHandle });
  
  await renderPdfPreview(makeActivity({ form: { file_link_id: "link-prompt-pdf" } }));
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /Accès sécurisé requis/);
});

test("renderPdfPreview displays type error for non-PDF file", async () => {
  setupContainer("form");
  const mockHandle = {
    queryPermission: async () => "granted",
    getFile: async () => ({ name: "test.xlsx", type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })
  };
  await idbSetFileLink("link-invalid-pdf", { name: "test.xlsx", handle: mockHandle });

  await renderPdfPreview(makeActivity({ form: { file_link_id: "link-invalid-pdf" } }));
  assert.match(document.getElementById("form-pdf-preview")!.innerHTML, /Le fichier lié n'est pas un document PDF/);
});

test("renderXlsxPreview shows empty message when no submission is linked", async () => {
  setupContainer("submission");
  await renderXlsxPreview("submission", makeActivity({ submission: { file_link_id: "" } }));
  assert.match(document.getElementById("submission-xlsx-preview")!.innerHTML, /Aucune soumission liée/);
});

test("renderXlsxPreview shows permission prompt when read permission is not granted", async () => {
  setupContainer("submission");
  const mockHandle = {
    queryPermission: async () => "prompt",
    requestPermission: async () => "denied"
  };
  await idbSetFileLink("link-prompt-xlsx", { name: "test.xlsx", handle: mockHandle });

  await renderXlsxPreview("submission", makeActivity({ submission: { file_link_id: "link-prompt-xlsx" } }));
  assert.match(document.getElementById("submission-xlsx-preview")!.innerHTML, /Accès sécurisé requis/);
});

