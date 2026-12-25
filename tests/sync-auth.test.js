import test from "node:test";
import assert from "node:assert/strict";
import { getStudyFlowSupabaseClient } from "../js/sync/auth.js";
import { STUDYFLOW_SYNC_CONFIG, isStudyFlowSyncConfigured } from "../js/sync/config.js";

test("cloud sync remains disabled until final activation configuration", async () => {
  assert.equal(STUDYFLOW_SYNC_CONFIG.enabled, false);
  assert.equal(isStudyFlowSyncConfigured(), false);
  await assert.rejects(getStudyFlowSupabaseClient(), /not configured or is still disabled/);
});
