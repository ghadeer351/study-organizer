import test from "node:test";
import assert from "node:assert/strict";
import { getStudyFlowSupabaseClient } from "../js/sync/auth.js";
import { STUDYFLOW_SYNC_CONFIG, isStudyFlowSyncConfigured } from "../js/sync/config.js";

test("configured StudyFlow cloud client passes activation checks", () => {
  assert.equal(isStudyFlowSyncConfigured(), true);
  assert.match(STUDYFLOW_SYNC_CONFIG.supabaseUrl, /^https:\/\//);
  assert.match(STUDYFLOW_SYNC_CONFIG.publishableKey, /^sb_publishable_/);
});

test("cloud sync rejects an explicitly disabled or incomplete configuration", async () => {
  const disabledConfig = { ...STUDYFLOW_SYNC_CONFIG, enabled: false };
  const incompleteConfig = { ...STUDYFLOW_SYNC_CONFIG, publishableKey: "" };

  assert.equal(isStudyFlowSyncConfigured(disabledConfig), false);
  assert.equal(isStudyFlowSyncConfigured(incompleteConfig), false);
  await assert.rejects(getStudyFlowSupabaseClient(disabledConfig), /not configured or is still disabled/);
});
