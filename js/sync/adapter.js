/**
 * Local StudyFlow <-> cloud payload adapter.
 *
 * This module only reads IndexedDB and prepares/validates transport payloads.
 * It does not authenticate, access Supabase, upload files, or enable sync.
 */

import { openDatabase } from "../storage.js";
import {
  SYNC_FILE_STORE_NAMES,
  SYNC_STORE_DEFINITIONS,
  SYNCABLE_STORE_NAMES,
  describeSyncFile,
  getSyncRecordId,
  splitSyncRecord
} from "./core.js";

const RESERVED_SYNC_FIELD = "__studyflowSync";

function assertSyncableStore(storeName) {
  if (!SYNCABLE_STORE_NAMES.includes(storeName)) {
    throw new TypeError(`Store is not eligible for sync: ${String(storeName)}`);
  }
}

function toJsonSafe(value, path = "data", seen = new WeakSet()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(`Non-finite number at ${path} is not sync-safe.`);
    return value;
  }
  if (typeof value === "undefined") return undefined;
  if (typeof value === "bigint" || typeof value === "function" || typeof value === "symbol") {
    throw new TypeError(`Unsupported value at ${path}; cloud records must be JSON-safe.`);
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new TypeError(`Invalid date at ${path}.`);
    return value.toISOString();
  }
  if (typeof Blob !== "undefined" && value instanceof Blob) {
    throw new TypeError(`Binary payload found inside ${path}; files must use the separate file channel.`);
  }
  if (typeof value !== "object") {
    throw new TypeError(`Unsupported value at ${path}.`);
  }
  if (seen.has(value)) throw new TypeError(`Circular data detected at ${path}.`);

  if (Array.isArray(value)) {
    seen.add(value);
    const result = value.map((item, index) => {
      const safe = toJsonSafe(item, `${path}[${index}]`, seen);
      return safe === undefined ? null : safe;
    });
    seen.delete(value);
    return result;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError(`Unsupported object type at ${path}; only plain JSON objects are sync-safe.`);
  }

  seen.add(value);
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    if (["__proto__", "constructor", "prototype"].includes(key)) {
      throw new TypeError(`Unsafe property name at ${path}.`);
    }
    if (key === RESERVED_SYNC_FIELD) {
      throw new TypeError(`Reserved property ${RESERVED_SYNC_FIELD} is not allowed in StudyFlow records.`);
    }
    const safe = toJsonSafe(item, `${path}.${key}`, seen);
    if (safe !== undefined) result[key] = safe;
  }
  seen.delete(value);
  return result;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function fingerprintSyncData(data, file = null) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure fingerprinting is unavailable in this browser.");
  }
  const normalized = toJsonSafe(data);
  const input = stableJson({
    data: normalized,
    file: file ? {
      fileName: file.fileName,
      mimeType: file.mimeType,
      size: file.size,
      sha256: file.sha256
    } : null
  });
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Converts one IndexedDB record into a transport-ready row and optional
 * binary payload. Blob bytes are never embedded in the JSON row.
 */
export async function prepareSyncRecord(storeName, record, options = {}) {
  assertSyncableStore(storeName);
  const separated = splitSyncRecord(storeName, record);
  const data = toJsonSafe(separated.data);

  let file = null;
  if (SYNC_FILE_STORE_NAMES.includes(storeName)) {
    if (!separated.blob) {
      throw new TypeError(`The file payload for ${storeName}/${separated.recordId} is missing.`);
    }
    file = {
      ...(await describeSyncFile(storeName, record)),
      blob: separated.blob
    };
    if (Number.isFinite(Number(data.size)) && Number(data.size) !== file.size) {
      throw new Error(`Stored file size does not match the binary payload for ${storeName}/${separated.recordId}.`);
    }
  } else if (separated.blob) {
    throw new TypeError(`Unexpected file payload in non-file store: ${storeName}`);
  }

  const updatedAtCandidate = options.updatedAt || record.updatedAt || options.now;
  const updatedAtDate = updatedAtCandidate ? new Date(updatedAtCandidate) : new Date();
  if (Number.isNaN(updatedAtDate.getTime())) {
    throw new TypeError(`Invalid updatedAt value for ${storeName}/${separated.recordId}.`);
  }

  const requestedRevision = options.revision ?? record.revision;
  const revision = Number.isSafeInteger(requestedRevision) && requestedRevision > 0
    ? requestedRevision
    : 1;
  const fingerprint = await fingerprintSyncData(data, file);

  return Object.freeze({
    row: Object.freeze({
      store_name: storeName,
      record_id: separated.recordId,
      data,
      file_metadata: file ? {
        file_name: file.fileName,
        mime_type: file.mimeType,
        size: file.size,
        sha256: file.sha256,
        storage_path: null
      } : null,
      updated_at: updatedAtDate.toISOString(),
      deleted_at: null,
      revision
    }),
    file: file ? Object.freeze(file) : null,
    fingerprint
  });
}

/**
 * Reads one record by its real IndexedDB keyPath. This deliberately does not
 * read whole stores, keeping file transfer work bounded to claimed journal rows.
 */
export async function readSyncRecord(storeName, recordId) {
  assertSyncableStore(storeName);
  if ((typeof recordId !== "string" && typeof recordId !== "number") || String(recordId).length === 0) {
    throw new TypeError("A valid sync record identifier is required.");
  }

  const db = await openDatabase();
  const transaction = db.transaction([storeName], "readonly");
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("Could not read the local sync record."));
    transaction.onerror = () => reject(transaction.error || new Error("Could not read the local sync record."));
  });
  const request = transaction.objectStore(storeName).get(recordId);
  let record;
  request.onsuccess = () => { record = request.result; };
  request.onerror = () => transaction.abort();
  await done;
  return record ?? null;
}

/**
 * Converts a journal item into a prepared upsert or tombstone.
 * A missing upsert is returned as stale rather than inventing a delete;
 * a later delete journal item remains responsible for the tombstone.
 */
export async function prepareJournalChange(entry, options = {}) {
  assertSyncableStore(entry?.storeName);
  if (entry.operation === "delete") {
    return Object.freeze({
      status: "ready",
      operation: "delete",
      row: createRemoteTombstone(entry.storeName, entry.recordId, {
        deletedAt: entry.createdAt || options.now || Date.now(),
        revision: options.revision ?? entry.revision
      }),
      file: null,
      fingerprint: null
    });
  }
  if (entry.operation !== "upsert") {
    throw new TypeError("Journal operation must be upsert or delete.");
  }

  const record = await readSyncRecord(entry.storeName, entry.recordId);
  if (!record) {
    return Object.freeze({
      status: "stale",
      operation: "upsert",
      storeName: entry.storeName,
      recordId: String(entry.recordId),
      reason: "record-no-longer-exists"
    });
  }

  const prepared = await prepareSyncRecord(entry.storeName, record, options);
  return Object.freeze({
    status: "ready",
    operation: "upsert",
    ...prepared
  });
}

/**
 * Validates and rebuilds a local record from a cloud row.
 * File-store rows require the separately downloaded Blob; no empty placeholder
 * is ever written over a real local attachment.
 */
export async function restoreSyncRecord(row, options = {}) {
  const storeName = row?.store_name;
  assertSyncableStore(storeName);
  if (row.deleted_at) {
    throw new TypeError("Tombstones must be applied through the deletion path, not restored as records.");
  }
  if (!row.data || typeof row.data !== "object" || Array.isArray(row.data)) {
    throw new TypeError("Remote record data must be a JSON object.");
  }

  const data = toJsonSafe(row.data);
  if (Object.hasOwn(data, RESERVED_SYNC_FIELD)) {
    throw new TypeError(`Remote record contains reserved field ${RESERVED_SYNC_FIELD}.`);
  }

  const recordId = String(row.record_id ?? "");
  if (!recordId) throw new TypeError("Remote record is missing record_id.");
  const derivedId = getSyncRecordId(storeName, data);
  if (derivedId !== recordId) {
    throw new Error(`Remote record key mismatch for ${storeName}: expected ${recordId}, received ${derivedId}.`);
  }

  let record = { ...data };
  if (SYNC_FILE_STORE_NAMES.includes(storeName)) {
    const blob = options.blob;
    if (!(typeof Blob !== "undefined" && blob instanceof Blob)) {
      throw new TypeError(`Remote file payload is required for ${storeName}/${recordId}.`);
    }
    if (Number.isFinite(Number(data.size)) && Number(data.size) !== blob.size) {
      throw new Error(`Downloaded file size mismatch for ${storeName}/${recordId}.`);
    }
    const expectedSha256 = options.expectedSha256 || row.file_metadata?.sha256;
    if (expectedSha256) {
      const actual = (await describeSyncFile(storeName, {
        ...data,
        [SYNC_STORE_DEFINITIONS[storeName].keyPath]: recordId,
        blob
      })).sha256;
      if (actual !== expectedSha256) {
        throw new Error(`Downloaded file hash mismatch for ${storeName}/${recordId}.`);
      }
    }
    record.blob = blob;
  } else if (options.blob) {
    throw new TypeError(`Unexpected downloaded file for non-file store: ${storeName}`);
  }

  return record;
}

export function createRemoteTombstone(storeName, recordId, options = {}) {
  assertSyncableStore(storeName);
  if ((typeof recordId !== "string" && typeof recordId !== "number") || String(recordId).length === 0) {
    throw new TypeError("A valid tombstone record identifier is required.");
  }
  const timestamp = new Date(options.deletedAt || options.now || Date.now());
  if (Number.isNaN(timestamp.getTime())) throw new TypeError("Invalid tombstone timestamp.");
  const revision = Number.isSafeInteger(options.revision) && options.revision > 0
    ? options.revision
    : 1;
  return Object.freeze({
    store_name: storeName,
    record_id: String(recordId),
    data: null,
    updated_at: timestamp.toISOString(),
    deleted_at: timestamp.toISOString(),
    revision
  });
}


/**
 * Validates and prepares a complete remote batch before opening a write
 * transaction. A malformed row or missing/corrupt file rejects the whole batch.
 */
export async function prepareRemoteSyncBatch(rows, options = {}) {
  if (!Array.isArray(rows)) throw new TypeError("Remote sync batch must be an array.");
  const seen = new Set();
  const prepared = [];

  for (const row of rows) {
    const storeName = row?.store_name;
    assertSyncableStore(storeName);
    const recordId = String(row?.record_id ?? "");
    if (!recordId) throw new TypeError("Remote record is missing record_id.");
    const identity = `${storeName}:${recordId}`;
    if (seen.has(identity)) throw new TypeError(`Duplicate remote record in batch: ${identity}`);
    seen.add(identity);

    const revision = Number(row.revision);
    if (!Number.isSafeInteger(revision) || revision < 1) {
      throw new TypeError(`Invalid remote revision for ${identity}.`);
    }
    const updatedAt = new Date(row.updated_at || "");
    if (Number.isNaN(updatedAt.getTime())) {
      throw new TypeError(`Invalid remote updated_at for ${identity}.`);
    }

    if (row.deleted_at) {
      const deletedAt = new Date(row.deleted_at);
      if (Number.isNaN(deletedAt.getTime())) {
        throw new TypeError(`Invalid remote deleted_at for ${identity}.`);
      }
      prepared.push({
        storeName, recordId, operation: "delete", record: null,
        metadata: {
          key: `remote:${storeName}:${recordId}`,
          value: { revision, updatedAt: updatedAt.toISOString(), deletedAt: deletedAt.toISOString() },
          updatedAt: new Date().toISOString()
        }
      });
      continue;
    }

    const blob = options.files?.[identity] || null;
    const record = await restoreSyncRecord(row, { blob, expectedSha256: options.fileHashes?.[identity] || row.file_metadata?.sha256 });
    const file = blob ? await describeSyncFile(storeName, {
      ...record,
      [SYNC_STORE_DEFINITIONS[storeName].keyPath]: recordId,
      blob
    }) : null;
    const fingerprint = await fingerprintSyncData(row.data, file);
    prepared.push({
      storeName, recordId, operation: "upsert", record,
      metadata: {
        key: `remote:${storeName}:${recordId}`,
        value: { revision, updatedAt: updatedAt.toISOString(), deletedAt: null, fingerprint },
        updatedAt: new Date().toISOString()
      }
    });
  }

  return prepared;
}

/**
 * Applies a prevalidated remote batch atomically to IndexedDB.
 *
 * A pending local journal entry is treated as a conflict and prevents the
 * remote row from overwriting local work. Remote writes do not create local
 * journal entries, so they cannot echo back to the cloud.
 */
export async function applyRemoteSyncBatch(rows, options = {}) {
  const prepared = await prepareRemoteSyncBatch(rows, options);
  if (!prepared.length) return { applied: 0, deleted: 0 };

  const db = await openDatabase();
  const transaction = db.transaction(
    [...new Set([...prepared.map((item) => item.storeName), "syncJournal", "syncMetadata"])],
    "readwrite"
  );
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("Remote sync transaction aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("Remote sync transaction failed."));
  });

  const journalIndex = transaction.objectStore("syncJournal").index("recordKey");
  const metadataStore = transaction.objectStore("syncMetadata");
  let applied = 0;
  let deleted = 0;
  let index = 0;

  const applyNext = () => {
    if (index >= prepared.length) return;
    const item = prepared[index++];
    const lookup = journalIndex.openCursor(IDBKeyRange.only([item.storeName, item.recordId]));
    let hasPendingLocalChange = false;
    lookup.onerror = () => transaction.abort();
    lookup.onsuccess = () => {
      const cursor = lookup.result;
      if (cursor) {
        if (cursor.value.status === "pending" || cursor.value.status === "processing") {
          hasPendingLocalChange = true;
        }
        cursor.continue();
        return;
      }

      if (hasPendingLocalChange) {
        transaction.abort();
        return;
      }

      const store = transaction.objectStore(item.storeName);
      if (item.operation === "delete") {
        store.delete(item.recordId);
        deleted += 1;
      } else {
        store.put(item.record);
        applied += 1;
      }
      metadataStore.put(item.metadata);
      applyNext();
    };
  };

  applyNext();
  await done;
  if (!options.suppressEvent && typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent("studyflow:remote-change", {
      detail: { applied, deleted }
    }));
  }
  return { applied, deleted };
}


/**
 * Explicit conflict-resolution path for choosing the cloud copy when the cloud
 * record is absent. Removes the local row and its queued local mutations in a
 * single transaction, without generating a new outbound delete.
 */
export async function deleteLocalSyncRecord(storeName, recordId) {
  assertSyncableStore(storeName);
  if ((typeof recordId !== "string" && typeof recordId !== "number") || String(recordId).length === 0) {
    throw new TypeError("A valid local sync record identifier is required.");
  }

  const normalizedId = String(recordId);
  const db = await openDatabase();
  const transaction = db.transaction(
    [storeName, "syncJournal", "syncMetadata"],
    "readwrite"
  );
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("Local conflict resolution aborted."));
    transaction.onerror = () => reject(transaction.error || new Error("Local conflict resolution failed."));
  });

  transaction.objectStore(storeName).delete(recordId);
  const journalIndex = transaction.objectStore("syncJournal").index("recordKey");
  const request = journalIndex.openCursor([storeName, normalizedId]);
  request.onerror = () => transaction.abort();
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    cursor.delete();
    cursor.continue();
  };

  const metadata = transaction.objectStore("syncMetadata");
  metadata.delete(`remote:${storeName}:${normalizedId}`);
  metadata.delete(`conflict:${storeName}:${normalizedId}`);
  await done;
  if (typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent("studyflow:remote-change", {
      detail: { applied: 0, deleted: 1 }
    }));
  }
  return true;
}
