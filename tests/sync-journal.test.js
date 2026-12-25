import { BACKUP_STORE_NAMES_BY_VERSION } from "../js/backup.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  isJournalEntryLeaseExpired,
  normalizeJournalChange,
  SYNC_JOURNAL_DATABASE,
  SYNC_JOURNAL_VERSION,
  createReconciliationEntry,
  RECONCILIATION_META_KEY
} from "../js/sync/journal.js";

test("journal change validation normalizes record identifiers and timestamps", () => {
  assert.deepEqual(normalizeJournalChange({
    storeName: "lectures",
    recordId: 123,
    operation: "upsert"
  }, "2026-12-25T10:00:00.000Z"), {
    storeName: "lectures",
    recordId: "123",
    operation: "upsert",
    createdAt: "2026-12-25T10:00:00.000Z",
    origin: "local"
  });
});

test("journal rejects unknown stores, empty keys, and unsupported operations", () => {
  assert.throws(() => normalizeJournalChange({
    storeName: "unknown", recordId: "1", operation: "upsert"
  }), /Unsupported/);
  assert.throws(() => normalizeJournalChange({
    storeName: "lectures", recordId: "", operation: "upsert"
  }), /recordId/);
  assert.throws(() => normalizeJournalChange({
    storeName: "lectures", recordId: "1", operation: "update"
  }), /upsert or delete/);
});

test("expired processing leases can be recovered after an interrupted session", () => {
  const now = Date.parse("2026-12-25T10:00:00.000Z");
  assert.equal(isJournalEntryLeaseExpired({
    status: "processing", leaseUntil: "2026-12-25T09:59:00.000Z"
  }, now), true);
  assert.equal(isJournalEntryLeaseExpired({
    status: "processing", leaseUntil: "2026-12-25T10:01:00.000Z"
  }, now), false);
  assert.equal(isJournalEntryLeaseExpired({
    status: "pending", leaseUntil: "2026-12-25T09:59:00.000Z"
  }, now), false);
});


test("journal is stored in the same versioned database as user records", () => {
  assert.equal(SYNC_JOURNAL_DATABASE, "StudyFlowDB");
  assert.equal(SYNC_JOURNAL_VERSION, 11);
});

test("device-local settings cannot enter the sync journal", () => {
  assert.throws(() => normalizeJournalChange({
    storeName: "settings", recordId: "import-root-handle", operation: "upsert"
  }), /device-local/);
});


test("journal preserves an explicit remote origin", () => {
  assert.equal(normalizeJournalChange({
    storeName: "lectures", recordId: "l-1", operation: "upsert", origin: "remote"
  }).origin, "remote");
});


test("reconciliation entries contain only a key pointer and retry metadata", () => {
  assert.deepEqual(createReconciliationEntry(
    "attachments",
    "lecture-9",
    "2026-12-25T10:00:00.000Z"
  ), {
    storeName: "attachments",
    recordId: "lecture-9",
    operation: "upsert",
    createdAt: "2026-12-25T10:00:00.000Z",
    origin: "local",
    status: "pending",
    attempts: 0,
    leaseUntil: null,
    lastError: null
  });
  assert.equal(RECONCILIATION_META_KEY, "initialReconciliationV1");
});

test("reconciliation rejects device-local and unknown stores", () => {
  assert.throws(() => createReconciliationEntry("settings", "local-handle"), /device-local/);
  assert.throws(() => createReconciliationEntry("not-a-store", "record-1"), /Unsupported/);
});


test("version 11 backup layout includes both sync metadata stores", () => {
  const stores = BACKUP_STORE_NAMES_BY_VERSION[11];
  assert.equal(stores.length, 13);
  assert.equal(stores.includes("syncJournal"), true);
  assert.equal(stores.includes("syncMetadata"), true);
  assert.equal(stores.includes("settings"), true);
});
