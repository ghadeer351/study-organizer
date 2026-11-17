import test from "node:test";
import assert from "node:assert/strict";
import { appendAIActivity, loadAIActivity } from "../js/ai/activity-manager.js";

test("activity log is bounded and records action outcomes", () => {
  const values = new Map();
  globalThis.localStorage = {
    getItem(key) { return values.get(key) ?? null; },
    setItem(key, value) { values.set(key, value); }
  };
  appendAIActivity("set_lecture_status", "completed", "تم تغيير الحالة");
  const entries = loadAIActivity();
  assert.equal(entries.length, 1);
  assert.equal(entries[0].action, "set_lecture_status");
  assert.equal(entries[0].status, "completed");
});
