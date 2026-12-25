import test from "node:test";
import assert from "node:assert/strict";
import {
  applyRemoteSyncRow,
  downloadSyncFile,
  uploadSyncFile
} from "../js/sync/transport.js";
import { prepareSyncRecord } from "../js/sync/adapter.js";

const ownerId = "123e4567-e89b-42d3-a456-426614174000";

test("file uploads use deterministic user-scoped paths and verified metadata", async () => {
  const blob = new Blob(["pdf bytes"], { type: "application/pdf" });
  const prepared = await prepareSyncRecord("subjectCourseFiles", {
    id: "file-1",
    subjectId: "subject-1",
    fileName: "lecture.pdf",
    mimeType: "application/pdf",
    size: blob.size,
    blob
  });

  let uploaded;
  const client = {
    from() { throw new Error("not used"); },
    rpc() { throw new Error("not used"); },
    storage: {
      from(bucket) {
        assert.equal(bucket, "studyflow-files");
        return {
          async upload(path, file, options) {
            uploaded = { path, file, options };
            return { data: { path }, error: null };
          }
        };
      }
    }
  };

  const metadata = await uploadSyncFile(client, ownerId, prepared);
  assert.equal(uploaded.file, blob);
  assert.ok(uploaded.path.startsWith(ownerId + "/subjectCourseFiles/file-1/"));
  assert.equal(metadata.storage_path, uploaded.path);
  assert.equal(metadata.sha256, prepared.file.sha256);
  assert.equal(metadata.size, blob.size);
});

test("downloaded cloud files are checked against owner path, size and hash", async () => {
  const blob = new Blob(["downloaded"], { type: "application/pdf" });
  const { hashBlob } = await import("../js/sync/core.js");
  const sha256 = await hashBlob(blob);
  const path = ownerId + "/subjectCourseFiles/file-2/" + sha256;
  const client = {
    from() { throw new Error("not used"); },
    rpc() { throw new Error("not used"); },
    storage: {
      from() {
        return { async download() { return { data: blob, error: null }; } };
      }
    }
  };

  const downloaded = await downloadSyncFile(client, {
    owner_id: ownerId,
    file_metadata: { storage_path: path, sha256, size: blob.size }
  });
  assert.equal(downloaded.size, blob.size);
  await assert.rejects(
    downloadSyncFile(client, {
      owner_id: ownerId,
      file_metadata: { storage_path: "another-user/file.pdf", sha256, size: blob.size }
    }),
    /does not belong/
  );
});

test("cloud row writes report compare-and-swap conflicts", async () => {
  const client = {
    from() { throw new Error("not used"); },
    storage: { from() { throw new Error("not used"); } },
    async rpc(name, args) {
      assert.equal(name, "studyflow_apply_sync_record");
      assert.equal(args.p_expected_revision, 4);
      return { data: [{ applied: false, revision: null, current_revision: 5 }], error: null };
    }
  };

  const result = await applyRemoteSyncRow(client, ownerId, {
    store_name: "grades",
    record_id: "grade-1",
    data: { id: "grade-1" },
    updated_at: "2026-12-25T12:00:00.000Z",
    deleted_at: null
  }, 4);
  assert.deepEqual(result, { status: "conflict", currentRevision: 5 });
});
