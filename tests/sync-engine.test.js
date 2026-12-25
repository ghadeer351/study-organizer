import test from "node:test";
import assert from "node:assert/strict";
import {
  resolveSyncConflict,
  runSyncCycle
} from "../js/sync/engine.js";

test("sync cycle requires an authenticated client and account", async () => {
  await assert.rejects(runSyncCycle(null, ""), /authenticated Supabase client/);
});

test("conflict resolution rejects unsupported choices", async () => {
  await assert.rejects(
    resolveSyncConflict({}, "123e4567-e89b-42d3-a456-426614174000", "grades", "grade-1", "overwrite-everything"),
    /keep-local or use-cloud/
  );
});
