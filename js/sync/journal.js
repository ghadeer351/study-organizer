/**
 * Durable local change journal for StudyFlow.
 *
 * Stored in a separate IndexedDB database so the existing StudyFlowDB schema
 * and all user records remain untouched. This module is dormant until a caller
 * explicitly enqueues a change; it performs no network requests.
 */

import { SYNC_STORE_DEFINITIONS } from "./core.js";

export const SYNC_JOURNAL_DATABASE = "StudyFlowSyncDB";
export const SYNC_JOURNAL_VERSION = 1;
export const SYNC_JOURNAL_STORE = "journal";
export const SYNC_JOURNAL_META_STORE = "meta";
export const DEFAULT_LEASE_MS = 60_000;

let databasePromise;

export function normalizeJournalChange(change, now = new Date().toISOString()) {
  const storeName = change?.storeName;
  if (!Object.hasOwn(SYNC_STORE_DEFINITIONS, storeName)) {
    throw new TypeError("Unsupported store in sync journal change.");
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
    createdAt: now
  };
}

export function isJournalEntryLeaseExpired(entry, now = Date.now()) {
  if (entry?.status !== "processing") return false;
  const leaseUntil = Date.parse(entry.leaseUntil || "");
  return !Number.isFinite(leaseUntil) || leaseUntil <= now;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB request failed."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("Sync journal transaction aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("Sync journal transaction failed."));
  });
}

export function openSyncJournal() {
  if (databasePromise) return databasePromise;
  if (!globalThis.indexedDB) {
    return Promise.reject(new Error("IndexedDB is unavailable; the sync journal cannot be opened."));
  }

  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(SYNC_JOURNAL_DATABASE, SYNC_JOURNAL_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SYNC_JOURNAL_STORE)) {
        const store = db.createObjectStore(SYNC_JOURNAL_STORE, {
          keyPath: "sequence",
          autoIncrement: true
        });
        store.createIndex("status", "status", { unique: false });
        store.createIndex("createdAt", "createdAt", { unique: false });
        store.createIndex("recordKey", ["storeName", "recordId"], { unique: false });
      }
      if (!db.objectStoreNames.contains(SYNC_JOURNAL_META_STORE)) {
        db.createObjectStore(SYNC_JOURNAL_META_STORE, { keyPath: "key" });
      }
    };
    request.onerror = () => reject(request.error || new Error("Could not open sync journal."));
    request.onblocked = () => reject(new Error("Sync journal upgrade is blocked by another open tab."));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        databasePromise = undefined;
      };
      resolve(db);
    };
  }).catch((error) => {
    databasePromise = undefined;
    throw error;
  });

  return databasePromise;
}

export async function enqueueSyncChanges(changes, options = {}) {
  if (!Array.isArray(changes) || changes.length === 0) return [];
  const now = options.now || new Date().toISOString();
  const normalized = changes.map((change) => normalizeJournalChange(change, now));
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  const sequences = normalized.map((change) => {
    const request = store.add({
      ...change,
      status: "pending",
      attempts: 0,
      leaseUntil: null,
      lastError: null
    });
    return requestResult(request);
  });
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
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);
  const entries = await requestResult(store.getAll());
  const eligible = entries
    .filter((entry) => entry.status === "pending" || isJournalEntryLeaseExpired(entry, nowMs))
    .sort((a, b) => a.sequence - b.sequence)
    .slice(0, limit);

  for (const entry of eligible) {
    store.put({
      ...entry,
      status: "processing",
      attempts: (Number(entry.attempts) || 0) + 1,
      leaseUntil,
      lastAttemptAt: now
    });
  }
  await done;
  return eligible.map((entry) => ({
    ...entry,
    status: "processing",
    attempts: (Number(entry.attempts) || 0) + 1,
    leaseUntil,
    lastAttemptAt: now
  }));
}

export async function acknowledgeSyncChanges(sequences) {
  if (!Array.isArray(sequences) || sequences.length === 0) return 0;
  const db = await openSyncJournal();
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
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readwrite");
  const done = transactionDone(transaction);
  const store = transaction.objectStore(SYNC_JOURNAL_STORE);

  const entries = await Promise.all(sequences
    .filter((sequence) => Number.isSafeInteger(sequence) && sequence > 0)
    .map((sequence) => requestResult(store.get(sequence))));

  for (const entry of entries) {
    if (!entry) continue;
    store.put({
      ...entry,
      status: "pending",
      leaseUntil: null,
      lastError: String(errorMessage).slice(0, 500)
    });
  }
  await done;
  return entries.filter(Boolean).length;
}

export async function getSyncJournalSnapshot() {
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_STORE], "readonly");
  const done = transactionDone(transaction);
  const entries = await requestResult(transaction.objectStore(SYNC_JOURNAL_STORE).getAll());
  await done;
  const pending = entries.filter((entry) => entry.status === "pending").length;
  const processing = entries.filter((entry) => entry.status === "processing").length;
  return {
    total: entries.length,
    pending,
    processing,
    oldestPendingAt: entries
      .filter((entry) => entry.status === "pending")
      .sort((a, b) => a.sequence - b.sequence)[0]?.createdAt || null
  };
}

export async function setSyncJournalMeta(key, value) {
  if (typeof key !== "string" || !key.trim()) throw new TypeError("Journal metadata key is required.");
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_META_STORE], "readwrite");
  const done = transactionDone(transaction);
  transaction.objectStore(SYNC_JOURNAL_META_STORE).put({ key, value, updatedAt: new Date().toISOString() });
  await done;
}

export async function getSyncJournalMeta(key) {
  const db = await openSyncJournal();
  const transaction = db.transaction([SYNC_JOURNAL_META_STORE], "readonly");
  const done = transactionDone(transaction);
  const result = await requestResult(transaction.objectStore(SYNC_JOURNAL_META_STORE).get(key));
  await done;
  return result?.value;
}
