import test from "node:test";
import assert from "node:assert/strict";
import "./indexeddb-mock.ts";
import { dom } from "./dom-mock.ts";

test.after(() => dom.window.close());

import { listFolderEntries, uploadLegacyFolder } from "../src/activities-dom/supporting-docs/actions.ts";
import { renderSupportingDocsStatus } from "../src/activities-dom/supporting-docs/status.ts";
import { setAppState } from "../src/state/state.ts";
import { getActivityById as getActivityByIdTyped } from "../src/state/activities-repository.ts";

const getActivityById = (id: string): any => getActivityByIdTyped(id);
import { setAttachmentBackend, type AttachmentBackend } from "../src/services/attachments.ts";
import { setFilePicker } from "../src/activities-dom/pick-files.ts";

// --- Mock File System Access API primitives -------------------------------------------------

function makeFile(name: string, content = "x", lastModified = Date.now()): File {
  return new File([content], name, { lastModified });
}

class MockFileHandle {
  kind = "file" as const;
  name: string;
  private file: File;
  private writtenContent: string | null = null;

  constructor(file: File) {
    this.name = file.name;
    this.file = file;
  }

  async getFile(): Promise<File> {
    return this.writtenContent !== null ? new File([this.writtenContent], this.name) : this.file;
  }

  async createWritable() {
    return {
      write: async (data: File) => {
        this.writtenContent = await data.text();
      },
      close: async () => {}
    };
  }
}

class MockDirectoryHandle {
  kind = "directory" as const;
  name: string;
  children: Map<string, MockFileHandle | MockDirectoryHandle>;
  readwriteGranted: boolean;

  constructor(name: string, children: (MockFileHandle | MockDirectoryHandle)[] = [], readwriteGranted = true) {
    this.name = name;
    this.children = new Map(children.map(c => [c.name, c]));
    this.readwriteGranted = readwriteGranted;
  }

  async *values() {
    for (const child of this.children.values()) yield child;
  }

  async queryPermission(opts: { mode: string }) {
    if (opts.mode === "readwrite") return this.readwriteGranted ? "granted" : "prompt";
    return "granted";
  }

  async requestPermission(opts: { mode: string }) {
    if (opts.mode === "readwrite") return this.readwriteGranted ? "granted" : "denied";
    return "granted";
  }

  async getFileHandle(name: string, opts?: { create?: boolean }) {
    let handle = this.children.get(name);
    if (!handle && opts?.create) {
      handle = new MockFileHandle(makeFile(name, ""));
      this.children.set(name, handle);
    }
    if (!handle || handle.kind !== "file") throw new Error(`file not found: ${name}`);
    return handle as MockFileHandle;
  }
}

// --- listFolderEntries: recursive subfolder listing -----------------------------------------

test("listFolderEntries lists files at the root with an empty relativePath", async () => {
  const root = new MockDirectoryHandle("root", [
    new MockFileHandle(makeFile("b.pdf")),
    new MockFileHandle(makeFile("a.pdf"))
  ]);

  const entries = await listFolderEntries(root);
  assert.deepEqual(entries.map(e => e.name), ["a.pdf", "b.pdf"]);
  assert.deepEqual(entries.map(e => e.relativePath), ["", ""]);
});

test("listFolderEntries recurses into sub-folders and tags entries with their relative path", async () => {
  const invoices2026 = new MockDirectoryHandle("2026", [new MockFileHandle(makeFile("janvier.pdf"))]);
  const invoicesFolder = new MockDirectoryHandle("Factures", [invoices2026, new MockFileHandle(makeFile("index.txt"))]);
  const root = new MockDirectoryHandle("root", [invoicesFolder, new MockFileHandle(makeFile("racine.pdf"))]);

  const entries = await listFolderEntries(root);

  const byName = Object.fromEntries(entries.map(e => [e.name, e.relativePath]));
  assert.equal(byName["racine.pdf"], "");
  assert.equal(byName["index.txt"], "Factures");
  assert.equal(byName["janvier.pdf"], "Factures/2026");
  assert.equal(entries.length, 3);
});

test("listFolderEntries sorts by relativePath then name", async () => {
  const sub = new MockDirectoryHandle("sub", [new MockFileHandle(makeFile("z.pdf"))]);
  const root = new MockDirectoryHandle("root", [sub, new MockFileHandle(makeFile("a.pdf"))]);

  const entries = await listFolderEntries(root);
  // root-level "a.pdf" sorts before "sub/z.pdf" (empty relativePath < "sub").
  assert.deepEqual(entries.map(e => `${e.relativePath}/${e.name}`), ["/a.pdf", "sub/z.pdf"]);
});

// --- writeFilesToFolder: drag-and-drop upload ------------------------------------------------

// --- renderSupportingDocsStatus: shared files (Supabase Storage) -----------------------------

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

function cloudFile(name: string, uploaded_at: string, size = 10) {
  return { path: `activites/act-1/justificatifs/${name}`, name, size, type: "application/pdf", uploaded_at, uploaded_by: "a@b.ca" };
}

function makeActivity(overrides: any = {}) {
  return {
    id: "act-1",
    supporting_docs: { folder_link_id: "", linked_at: "", files: [] },
    ...overrides
  };
}

function setupContainer() {
  document.body.innerHTML = `
    <div id="supporting-docs-status"></div>
    <div id="activity-state-bar"></div>
    <input id="form-activity-internal-id" value="" />
    <table><tbody id="activities-table-body"></tbody></table>
    <div id="activities-empty-placeholder"></div>
    <button id="activities-reset-filters-btn"></button>
  `;
  return document.getElementById("supporting-docs-status")!;
}

function useActivity(act: any) {
  setAppState({ activities: [act], settings: {}, favorites: [] } as any);
}

const flush = () => new Promise(r => setTimeout(r, 0));

test("renderSupportingDocsStatus (no file) offers to add files and shows the drop zone", async () => {
  setAttachmentBackend(memoryBackend());
  const container = setupContainer();
  await renderSupportingDocsStatus(makeActivity());

  assert.match(container.innerHTML, /Aucune pièce justificative/);
  assert.ok(container.querySelector("#supporting-docs-add-btn"));
  assert.ok(container.querySelector("#supporting-docs-dropzone"));
  assert.equal(container.querySelector("#supporting-docs-search"), null);
});

test("renderSupportingDocsStatus disables adding and says why when storage is unavailable", async () => {
  setAttachmentBackend(null);
  const container = setupContainer();
  await renderSupportingDocsStatus(makeActivity());

  assert.equal((container.querySelector("#supporting-docs-add-btn") as HTMLButtonElement).disabled, true);
  assert.equal(container.querySelector("#supporting-docs-dropzone"), null);
  assert.match(container.innerHTML, /Connectez-vous/);
});

test("renderSupportingDocsStatus lists the shared files with search and sort", async () => {
  setAttachmentBackend(memoryBackend());
  const container = setupContainer();
  const act = makeActivity({
    supporting_docs: { files: [cloudFile("recu-janvier.pdf", "2026-01-01T00:00:00Z"), cloudFile("facture-avril.pdf", "2026-04-01T00:00:00Z")] }
  });
  await renderSupportingDocsStatus(act);

  const names = () => Array.from(container.querySelectorAll(".supporting-docs-list li > span:first-child")).map(el => el.textContent);
  assert.deepEqual(names(), ["facture-avril.pdf", "recu-janvier.pdf"]);
  assert.ok(container.querySelector("#supporting-docs-download-all-btn"));

  const sort = container.querySelector("#supporting-docs-sort") as HTMLSelectElement;
  sort.value = "date-asc";
  sort.dispatchEvent(new window.Event("change"));
  assert.deepEqual(names(), ["recu-janvier.pdf", "facture-avril.pdf"]);

  const search = container.querySelector("#supporting-docs-search") as HTMLInputElement;
  search.value = "facture";
  search.dispatchEvent(new window.Event("input"));
  assert.deepEqual(names(), ["facture-avril.pdf"]);
});

test("adding files uploads them and appends them to the activity", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend, "marie@exemple.ca");
  const act = makeActivity({ supporting_docs: { files: [cloudFile("ancien.pdf", "2026-01-01T00:00:00Z")] } });
  useActivity(act);
  const container = setupContainer();
  setFilePicker(async () => [new File(["a"], "reçu 1.pdf"), new File(["b"], "reçu 2.pdf")]);
  await renderSupportingDocsStatus(act);

  (container.querySelector("#supporting-docs-add-btn") as HTMLButtonElement).click();
  for (let i = 0; i < 5; i++) await flush();

  const files = getActivityById("act-1").supporting_docs.files;
  assert.deepEqual(files.map((f: any) => f.name), ["ancien.pdf", "reçu 1.pdf", "reçu 2.pdf"]);
  assert.equal(files[2].uploaded_by, "marie@exemple.ca");
  assert.equal(backend.files.size, 2);
  setFilePicker(null);
});

test("removing a file asks first, then deletes it for everyone", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  const doc = cloudFile("facture.pdf", "2026-01-01T00:00:00Z");
  backend.files.set(doc.path, new Blob(["x"]));
  const act = makeActivity({ supporting_docs: { files: [doc] } });
  useActivity(act);
  const container = setupContainer();
  await renderSupportingDocsStatus(act);

  (window as any).confirm = () => true;
  (container.querySelector("[data-supporting-doc-remove-idx]") as HTMLButtonElement).click();
  for (let i = 0; i < 3; i++) await flush();

  assert.deepEqual(getActivityById("act-1").supporting_docs.files, []);
  assert.deepEqual(backend.removed, [doc.path]);
});

test("an old local folder is flagged, and uploading it shares every file then forgets the link", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  const root = new MockDirectoryHandle("Justificatifs", [
    new MockFileHandle(makeFile("facture.pdf")),
    new MockDirectoryHandle("2026", [new MockFileHandle(makeFile("recu.pdf"))])
  ]);
  const { idbSetSupportingDocsFolder } = await import("../src/activities-dom/supporting-docs/db.ts");
  await idbSetSupportingDocsFolder("legacy-folder", { handle: root, name: "Justificatifs" });
  const act = makeActivity({ supporting_docs: { folder_link_id: "legacy-folder", linked_at: "2026-01-01", files: [] } });
  useActivity(act);
  const container = setupContainer();
  await renderSupportingDocsStatus(act);
  assert.match(container.innerHTML, /Dossier local, à téléverser/);

  await uploadLegacyFolder("act-1");

  const docs = getActivityById("act-1").supporting_docs;
  assert.equal(docs.folder_link_id, "");
  assert.deepEqual(docs.files.map((f: any) => f.name).sort(), ["2026_recu.pdf", "facture.pdf"]);
  assert.equal(backend.files.size, 2);
});

test("an old local folder linked on another computer is kept and nothing is uploaded", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  useActivity(makeActivity({ supporting_docs: { folder_link_id: "elsewhere", files: [] } }));
  setupContainer();

  await uploadLegacyFolder("act-1");

  assert.equal(getActivityById("act-1").supporting_docs.folder_link_id, "elsewhere");
  assert.equal(backend.files.size, 0);
});
