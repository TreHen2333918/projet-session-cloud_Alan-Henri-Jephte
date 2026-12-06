import test from "node:test";
import assert from "node:assert/strict";
import {
  safeStorageName,
  buildAttachmentPath,
  attachmentErrorMessage,
  attachmentsUnavailableReason,
  setAttachmentBackend,
  setAttachmentBackendFactory,
  uploadAttachment,
  downloadAttachment,
  deleteAttachments,
  hasAttachedFile,
  MAX_ATTACHMENT_BYTES,
  type AttachmentBackend
} from "../src/services/attachments.ts";

function memoryBackend(): AttachmentBackend & { files: Map<string, Blob> } {
  const files = new Map<string, Blob>();
  return {
    files,
    async upload(path, file) {
      if (files.has(path)) throw new Error("The resource already exists");
      files.set(path, file);
    },
    async download(path) {
      const blob = files.get(path);
      if (!blob) throw new Error("Object not found");
      return blob;
    },
    async remove(paths) {
      paths.forEach(p => files.delete(p));
    }
  };
}

test("safeStorageName keeps a readable name without accents, spaces or special characters", () => {
  assert.equal(safeStorageName("Contrat signé (v2).xlsx"), "Contrat_signe_v2_.xlsx");
  assert.equal(safeStorageName("../../etc/passwd"), "etc_passwd");
  assert.equal(safeStorageName(""), "fichier");
  assert.equal(safeStorageName("x".repeat(300)).length, 120);
});

test("buildAttachmentPath files each upload under its activity and folder, with a unique prefix", () => {
  const a = buildAttachmentPath("2627-015", "contrat", "contrat.xlsx", 1733400000000);
  const b = buildAttachmentPath("2627-015", "contrat", "contrat.xlsx", 1733400000000);
  assert.match(a, /^activites\/2627-015\/contrat\/1733400000000-[A-Za-z0-9-]+-contrat\.xlsx$/);
  assert.notEqual(a, b);
});

test("attachmentErrorMessage turns storage errors into French messages", () => {
  assert.match(attachmentErrorMessage(new Error("Object not found")), /n'existe plus/);
  assert.match(attachmentErrorMessage(new Error("new row violates row-level security policy")), /Accès refusé/);
  assert.match(attachmentErrorMessage(new Error("Payload too large")), /25 Mo/);
  assert.match(attachmentErrorMessage(new TypeError("Failed to fetch")), /Connexion Internet/);
});

test("attachments are unavailable until a session plugs in a backend", () => {
  setAttachmentBackend(null);
  assert.match(attachmentsUnavailableReason()!, /Connectez-vous/);

  // Signed in, but the build has no Supabase settings (VITE_SUPABASE_URL / _ANON_KEY).
  setAttachmentBackendFactory(async () => memoryBackend(), "a@b.ca");
  assert.match(attachmentsUnavailableReason()!, /pas encore configuré/);

  setAttachmentBackend(memoryBackend());
  assert.equal(attachmentsUnavailableReason(), null);
});

test("upload, download and delete round-trip a file and describe it for the activity", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend, "marie@exemple.ca");

  const cf = await uploadAttachment("act-1", "justificatifs", new File(["bonjour"], "reçu.pdf", { type: "application/pdf" }));
  assert.equal(cf.name, "reçu.pdf");
  assert.equal(cf.size, 7);
  assert.equal(cf.type, "application/pdf");
  assert.equal(cf.uploaded_by, "marie@exemple.ca");
  assert.ok(backend.files.has(cf.path));

  const file = await downloadAttachment(cf);
  assert.equal(file.name, "reçu.pdf");
  assert.equal(await file.text(), "bonjour");

  await deleteAttachments([cf, null, undefined]);
  assert.equal(backend.files.size, 0);
  await assert.doesNotReject(deleteAttachments([cf]));
});

test("uploadAttachment refuses files over 25 MB without calling the storage", async () => {
  const backend = memoryBackend();
  setAttachmentBackend(backend);
  const big = { size: MAX_ATTACHMENT_BYTES + 1, type: "", name: "gros.zip" } as unknown as File;
  await assert.rejects(uploadAttachment("act-1", "justificatifs", big), /25 Mo/);
  assert.equal(backend.files.size, 0);
});

test("hasAttachedFile counts both shared files and old local links", () => {
  assert.equal(hasAttachedFile(undefined), false);
  assert.equal(hasAttachedFile({ file_link_id: "" }), false);
  assert.equal(hasAttachedFile({ file_link_id: "local-1" }), true);
  assert.equal(hasAttachedFile({ file: { path: "activites/a/contrat/x" } as any }), true);
});
