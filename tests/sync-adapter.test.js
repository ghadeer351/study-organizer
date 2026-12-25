import test from "node:test";
import assert from "node:assert/strict";
import {
  createRemoteTombstone,
  fingerprintSyncData,
  prepareSyncRecord,
  restoreSyncRecord
} from "../js/sync/adapter.js";

test("non-file records become JSON-safe cloud rows", async () => {
  const prepared = await prepareSyncRecord("lectures", {
    id: "lecture-1",
    subjectId: "subject-1",
    title: "Signals",
    createdAt: new Date("2026-12-25T10:00:00.000Z")
  }, { now: "2026-12-25T11:00:00.000Z" });

  assert.equal(prepared.row.store_name, "lectures");
  assert.equal(prepared.row.record_id, "lecture-1");
  assert.equal(prepared.row.data.createdAt, "2026-12-25T10:00:00.000Z");
  assert.equal(prepared.row.updated_at, "2026-12-25T11:00:00.000Z");
  assert.equal(prepared.row.revision, 1);
  assert.equal(prepared.row.deleted_at, null);
  assert.equal(prepared.file, null);
  assert.match(prepared.fingerprint, /^[a-f0-9]{64}$/);
  assert.equal("blob" in prepared.row.data, false);
});

test("file records keep binary bytes separate from JSON metadata", async () => {
  const blob = new Blob(["pdf payload"], { type: "application/pdf" });
  const prepared = await prepareSyncRecord("subjectCourseFiles", {
    id: "file-1",
    subjectId: "subject-1",
    fileName: "lecture.pdf",
    mimeType: "application/pdf",
    size: blob.size,
    blob
  });

  assert.equal(prepared.row.data.id, "file-1");
  assert.equal("blob" in prepared.row.data, false);
  assert.equal(prepared.file.blob, blob);
  assert.equal(prepared.file.size, blob.size);
  assert.equal(prepared.file.mimeType, "application/pdf");
  assert.match(prepared.file.sha256, /^[a-f0-9]{64}$/);
  assert.match(prepared.fingerprint, /^[a-f0-9]{64}$/);
});

test("file restoration requires the binary payload and verifies its hash", async () => {
  const blob = new Blob(["restore me"], { type: "application/pdf" });
  const prepared = await prepareSyncRecord("secondaryAttachments", {
    id: "secondary-1",
    lectureId: "lecture-1",
    fileName: "notes.pdf",
    mimeType: "application/pdf",
    size: blob.size,
    blob
  });

  await assert.rejects(
    restoreSyncRecord(prepared.row),
    /file payload is required/
  );

  const restored = await restoreSyncRecord(prepared.row, {
    blob,
    expectedSha256: prepared.file.sha256
  });
  assert.equal(restored.id, "secondary-1");
  assert.equal(restored.lectureId, "lecture-1");
  assert.equal(restored.blob, blob);

  await assert.rejects(
    restoreSyncRecord(prepared.row, {
      blob: new Blob(["wrong file"], { type: "application/pdf" }),
      expectedSha256: prepared.file.sha256
    }),
    /hash mismatch/
  );
});

test("adapter rejects device-local settings and nested binary values", async () => {
  await assert.rejects(
    prepareSyncRecord("settings", { id: "local", value: "private" }),
    /not eligible for sync/
  );
  await assert.rejects(
    prepareSyncRecord("subjects", {
      id: "subject-1",
      metadata: { embedded: new Blob(["not allowed"]) }
    }),
    /Binary payload found/
  );
});

test("adapter rejects missing file bytes and mismatched record identifiers", async () => {
  await assert.rejects(
    prepareSyncRecord("attachments", {
      lectureId: "lecture-1",
      id: "attachment-1",
      fileName: "lecture.pdf",
      size: 12
    }),
    /file payload.*missing/
  );
  await assert.rejects(
    restoreSyncRecord({
      store_name: "lectures",
      record_id: "lecture-other",
      data: { id: "lecture-1", title: "Mismatch" },
      deleted_at: null
    }),
    /key mismatch/
  );
});

test("tombstones use the database column names and never carry record data", () => {
  assert.deepEqual(createRemoteTombstone("grades", "grade-1", {
    deletedAt: "2026-12-25T12:00:00.000Z",
    revision: 4
  }), {
    store_name: "grades",
    record_id: "grade-1",
    data: null,
    updated_at: "2026-12-25T12:00:00.000Z",
    deleted_at: "2026-12-25T12:00:00.000Z",
    revision: 4
  });
});

test("fingerprints are deterministic regardless of object key order", async () => {
  const first = await fingerprintSyncData({ b: 2, a: { y: 1, x: true } });
  const second = await fingerprintSyncData({ a: { x: true, y: 1 }, b: 2 });
  assert.equal(first, second);
});


test("tombstones reject empty record identifiers", () => {
  assert.throws(() => createRemoteTombstone("grades", ""), /record identifier/);
  assert.throws(() => createRemoteTombstone("settings", "local-setting"), /not eligible/);
});
