import test from "node:test";
import assert from "node:assert/strict";
import {
  SYNC_FILE_STORE_NAMES,
  SYNC_STORE_NAMES,
  SYNCABLE_STORE_NAMES,
  compareSyncVersions,
  describeSyncFile,
  getSyncRecordId,
  splitSyncRecord
} from "../js/sync/core.js";

test("sync manifest covers the current eleven IndexedDB stores", () => {
  assert.equal(SYNC_STORE_NAMES.length, 11);
  assert.equal(SYNCABLE_STORE_NAMES.length, 10);
  assert.equal(SYNCABLE_STORE_NAMES.includes("settings"), false);
  assert.deepEqual(SYNC_FILE_STORE_NAMES, [
    "attachments",
    "subjectCourseFiles",
    "secondaryAttachments"
  ]);
});

test("record identifiers follow each store's actual IndexedDB key path", () => {
  assert.equal(getSyncRecordId("attachments", { lectureId: "lecture-1" }), "lecture-1");
  assert.equal(getSyncRecordId("lectureContents", { lectureId: "lecture-2" }), "lecture-2");
  assert.equal(getSyncRecordId("subjectCourseAttachments", { subjectId: "subject-1" }), "subject-1");
  assert.throws(() => getSyncRecordId("unknown", { id: "x" }), /Unsupported/);
  assert.throws(() => getSyncRecordId("lectures", {}), /valid id key/);
});

test("binary payloads are separated from JSON metadata without mutation", () => {
  const blob = new Blob(["pdf bytes"], { type: "application/pdf" });
  const record = {
    id: "file-1",
    fileName: "lecture.pdf",
    mimeType: "application/pdf",
    size: blob.size,
    blob
  };
  const separated = splitSyncRecord("subjectCourseFiles", record);
  assert.equal(separated.recordId, "file-1");
  assert.equal(separated.blob, blob);
  assert.equal("blob" in separated.data, false);
  assert.equal(record.blob, blob);
  assert.throws(
    () => splitSyncRecord("lectures", { id: "lecture-1", blob }),
    /non-file store/
  );
});

test("version comparison never silently resolves equal-version conflicts", () => {
  assert.equal(compareSyncVersions(
    { revision: 3, updatedAt: "2026-01-02T00:00:00Z" },
    { revision: 2, updatedAt: "2026-01-01T00:00:00Z" }
  ), "local-newer");
  assert.equal(compareSyncVersions(
    { revision: 1, updatedAt: "2026-01-01T00:00:00Z" },
    { revision: 2, updatedAt: "2025-12-31T00:00:00Z" }
  ), "remote-newer");
  assert.equal(compareSyncVersions(
    { revision: 1, fingerprint: "same" },
    { revision: 1, fingerprint: "same" }
  ), "same");
  assert.equal(compareSyncVersions(
    { revision: 1, fingerprint: "local" },
    { revision: 1, fingerprint: "remote" }
  ), "conflict");
});

test("file descriptors include a SHA-256 digest and metadata only", async () => {
  const blob = new Blob(["studyflow-file"], { type: "application/pdf" });
  const record = {
    id: "file-2",
    fileName: "notes.pdf",
    mimeType: "application/pdf",
    blob
  };
  const descriptor = await describeSyncFile("secondaryAttachments", record);
  assert.equal(descriptor.recordId, "file-2");
  assert.equal(descriptor.fileName, "notes.pdf");
  assert.equal(descriptor.size, blob.size);
  assert.match(descriptor.sha256, /^[a-f0-9]{64}$/);
});
