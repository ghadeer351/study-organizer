/**
 * StudyFlow's durable sync journal API.
 *
 * The journal lives inside StudyFlowDB (version 11), alongside user records.
 * Storage mutations append journal entries in their original readwrite
 * transaction, making each local change and its sync pointer atomic.
 * This module performs no network requests.
 */

import { openDatabase } from "../storage.js";
import { SYNCABLE_STORE_NAMES } from "./core.js";

export const SYNC_JOURNAL_DATABASE = "StudyFlowDB";
export const SYNC_JOURNAL_VERSION = 11;
export const SYNC_JOURNAL_STORE = "syncJournal";
export const SYNC_JOURNAL_META_STORE = "syncMetadata";
export const DEFAULT_LEASE_MS = 60_000;

export function normalizeJournalChange(change, now = new Date().toISOString()) {
  const storeName = change?.storeName;
  if (!SYNCABLE_STORE_NAMES.includes(storeName)) {
    throw new TypeError("Unsupported store or device-local store in sync journal change.");
  }

  const recordId = change?.recordId;
  if ((typeof recordId !== "string" && typeof recordId !== "number") || String(recordId).length === 0) {
    throw new TypeError("A sync journal change requires a valid recordId.");
  }

  const operation = change?.operation;
  if (operation !== "upsert" && operation !== "delete") {
    throw new TypeError("Sync journal operation must be upsert or delete.");
  }

  return {
    storeName,
    recordId: String(recordId),
    operation,
    createdAt: now,
    origin: change?.origin === "remote" ? "remote" : "local"
  };
}

export function isJournalEntryLeaseExpired(entry, now = Date.now()) {
  if (entry?.status !== "processing") return false;
  const leaseUntil = Date.parse(entry.leaseUntil || "");
  return !Number.isFinite(leaseUntil) || leaseUntil <= now;
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("Sync journal transaction aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("Sync journal transaction failed."));
  });
}

export async function openSyncJournal() {
  return openDatabase();
}

export async function enqueueSyncChanges(changes, options = {}) {
  if (!Array.isArray(changes) || changes.length === 0) return [];
  const now = options.now || new Date().toISOString();
  const normalized = changes.map((change) => normalizeJournalChange(change, now));
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  const sequences = [];
  for (const change of normalized) {
    const request = store.add({
      ...change,
      status: "pending",
      attempts: 0,
      leaseUntil: null,
      lastError: null
    });
    sequences.push(new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("Could not enqueue sync change."));
    }));
  }
  const result = await Promise.all(sequences);
  await done;
  return result;
}

export async function claimPendingSyncChanges(options = {}) {
  const limit = Math.max(1, Math.min(100, Number(options.limit) || 20));
  const leaseMs = Math.max(5_000, Number(options.leaseMs) || DEFAULT_LEASE_MS);
  const nowMs = Number(options.nowMs) || Date.now();
  const now = new Date(nowMs).toISOString();
  const leaseUntil = new Date(nowMs + leaseMs).toISOString();
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  let claimed = [];

  const request = store.getAll();
  request.onsuccess = () => {
    const eligible = request.result
      .filter((entry) => entry.status === "pending" || isJournalEntryLeaseExpired(entry, nowMs))
      .sort((a, b) => a.sequence - b.sequence)
      .slice(0, limit);

    claimed = eligible.map((entry) => ({
      ...entry,
      status: "processing",
      attempts: (Number(entry.attempts) || 0) + 1,
      leaseUntil,
      lastAttemptAt: now
    }));

    for (const entry of claimed) store.put(entry);
  };
  request.onerror = () => transaction.abort();
  await done;
  return claimed;
}

export async function acknowledgeSyncChanges(sequences) {
  if (!Array.isArray(sequences) || sequences.length === 0) return 0;
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  for (const sequence of sequences) {
    if (Number.isSafeInteger(sequence) && sequence > 0) store.delete(sequence);
  }
  await done;
  return sequences.length;
}

export async function retrySyncChanges(sequences, errorMessage = "Sync failed") {
  if (!Array.isArray(sequences) || sequences.length === 0) return 0;
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  let retried = 0;

  for (const sequence of sequences) {
    if (!Number.isSafeInteger(sequence) || sequence <= 0) continue;
    const request = store.get(sequence);
    request.onsuccess = () => {
      if (!request.result) return;
      store.put({
        ...request.result,
        status: "pending",
        leaseUntil: null,
        lastError: String(errorMessage).slice(0, 500)
      });
      retried += 1;
    };
    request.onerror = () => transaction.abort();
  }
  await done;
  return retried;
}

export async function getSyncJournalSnapshot() {
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readonly");
  const done = transactionDone(transaction);
  const request = transaction.objectStore(SYNC_JOURNAL_STORE).getAll();
  let entries = [];
  request.onsuccess = () => { entries = request.result; };
  request.onerror = () => transaction.abort();
  await done;
  const pendingEntries = entries.filter((entry) => entry.status === "pending").sort((a, b) => a.sequence - b.sequence);
  return {
    total: entries.length,
    pending: pendingEntries.length,
    processing: entries.filter((entry) => entry.status === "processing").length,
    oldestPendingAt: pendingEntries[0]?.createdAt || null
  };
}

export async function setSyncJournalMeta(key, value) {
  if (typeof key !== "string" || !key.trim()) throw new TypeError("Journal metadata key is required.");
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_META_STORE], "readwrite");
  const done = transactionDone(transaction);
  transaction.objectStore(SYNC_JOURNAL_META_STORE).put({ key, value, updatedAt: new Date().toISOString() });
  await done;
}

export async function getSyncJournalMeta(key) {
  const db = await openDatabase();
  const transaction = db.transaction([SYNC_JOURNAL_META_STORE], "readonly");
  const done = transactionDone(transaction);
  const request = transaction.objectStore(SYNC_JOURNAL_META_STORE).get(key);
  let result;
  request.onsuccess = () => { result = request.result; };
  request.onerror = () => transaction.abort();
  await done;
  return result?.value;
}
