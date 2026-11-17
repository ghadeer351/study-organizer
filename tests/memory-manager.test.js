import test from "node:test";
import assert from "node:assert/strict";
import { appendChatHistory, getConversationContext, clearChatHistory } from "../js/ai/memory-manager.js";

function mockStorage() {
  const values = new Map();
  globalThis.localStorage = {
    setItem(key, value) { values.set(key, value); },
    getItem(key) { return values.get(key) ?? null; },
    removeItem(key) { values.delete(key); }
  };
  return values;
}

test("chat history is bounded and saved locally", () => {
  const values = mockStorage();
  const history = [];
  for (let index = 0; index < 90; index += 1) appendChatHistory(history, index % 2 ? "assistant" : "user", "message " + index);
  assert.equal(history.length, 80);
  assert.equal(JSON.parse(values.get("studyFlowTimoChat")).length, 80);
  assert.equal(getConversationContext(history).length, 10);
});

test("clearing chat history does not touch other local storage keys", () => {
  const values = mockStorage();
  values.set("studyFlowOtherSetting", "keep");
  const history = [{ role: "user", text: "hello" }];
  clearChatHistory(history);
  assert.equal(history.length, 0);
  assert.equal(values.get("studyFlowOtherSetting"), "keep");
  assert.equal(JSON.parse(values.get("studyFlowTimoChat")).length, 0);
});
