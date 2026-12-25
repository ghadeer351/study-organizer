/**
 * Bidirectional StudyFlow sync coordinator.
 *
 * This module is deliberately opt-in: importing it performs no work. The
 * caller must provide an authenticated Supabase client and invoke a cycle.
 */

import {
  applyRemoteSyncBatch,
  deleteLocalSyncRecord,
  fingerprintSyncData,
  prepareJournalChange,
  prepareSyncRecord,
  readSyncRecord
} from "./adapter.js";
import {
  acknowledgeSyncChanges,
  claimPendingSyncChanges,
  enqueueSyncChanges,
  getSyncJournalEntries,
  getSyncJournalMeta,
  getSyncJournalSnapshot,
  reconcileExistingRecords,
  retrySyncChanges,
  setSyncJournalMeta
} from "./journal.js";
import { describeSyncFile } from "./core.js";
import {
  applyRemoteSyncRow,
  downloadSyncFile,
  fetchRemoteSyncRows,
  removeSyncFile,
  uploadSyncFile
} from "./transport.js";

const BOOTSTRAP_META_KEY = "syncBootstrapV1";
const ACCOUNT_BINDING_META_KEY = "syncAccountBindingV1";

function identity(storeName, recordId) {
  return `${storeName}:${String(recordId)}`;
}

function remoteMetaKey(storeName, recordId) {
  return `remote:${storeName}:${String(recordId)}`;
}

function conflictMetaKey(storeName, recordId) {
  return `conflict:${storeName}:${String(recordId)}`;
}

function remoteFileDescriptor(metadata) {
  if (!metadata) return null;
  return {
    fileName: metadata.file_name,
    mimeType: metadata.mime_type,
    size: Number(metadata.size),
    sha256: metadata.sha256
  };
}

async function remoteFingerprint(row) {
  return fingerprintSyncData(row.data, remoteFileDescriptor(row.file_metadata));
}

async function saveRemoteMetadata(row, fingerprint = null) {
  await setSyncJournalMeta(remoteMetaKey(row.store_name, row.record_id), {
    revision: Number(row.revision),
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at || null,
    fingerprint
  });
  await setSyncJournalMeta(conflictMetaKey(row.store_name, row.record_id), null);
}

async function persistConflict(entry, remote, localFingerprint, reason) {
  await setSyncJournalMeta(conflictMetaKey(entry.storeName, entry.recordId), {
    storeName: entry.storeName,
    recordId: String(entry.recordId),
    operation: entry.operation,
    reason,
    baseRevision: (await getSyncJournalMeta(remoteMetaKey(entry.storeName, entry.recordId)))?.revision ?? null,
    remoteRevision: remote ? Number(remote.revision) : null,
    localFingerprint: localFingerprint || null,
    remoteFingerprint: remote && !remote.deleted_at ? await remoteFingerprint(remote) : null,
    detectedAt: new Date().toISOString()
  });
}

async function pullRemoteRows(client, ownerId, remoteRows) {
  const journal = await getSyncJournalEntries();
  const locallyPending = new Set(
    journal
      .filter((entry) => entry.status === "pending" || entry.status === "processing")
      .map((entry) => identity(entry.storeName, entry.recordId))
  );
  let applied = 0;
  let skipped = 0;
  let errors = 0;

  for (const row of remoteRows) {
    const key = identity(row.store_name, row.record_id);
    if (locallyPending.has(key) || await getSyncJournalMeta(conflictMetaKey(row.store_name, row.record_id))) {
      skipped += 1;
      continue;
    }

    try {
      const localRecord = await readSyncRecord(row.store_name, row.record_id);
      if (row.deleted_at && !localRecord) {
        await saveRemoteMetadata(row, null);
        skipped += 1;
        continue;
      }
      if (!row.deleted_at && localRecord) {
        const localPrepared = await prepareSyncRecord(row.store_name, localRecord);
        const cloudFingerprint = await remoteFingerprint(row);
        if (localPrepared.fingerprint === cloudFingerprint) {
          await saveRemoteMetadata(row, cloudFingerprint);
          skipped += 1;
          continue;
        }
      }

      const files = {};
      if (!row.deleted_at && row.file_metadata?.storage_path) {
        files[key] = await downloadSyncFile(client, row);
      }
      const result = await applyRemoteSyncBatch([row], { files, suppressEvent: true });
      if (row.deleted_at) {
        await saveRemoteMetadata(row, null);
      } else {
        await saveRemoteMetadata(row, await remoteFingerprint(row));
      }
      applied += result.applied + result.deleted;
    } catch (error) {
      errors += 1;
      await setSyncJournalMeta(`pullError:${key}`, {
        message: String(error?.message || error).slice(0, 500),
        occurredAt: new Date().toISOString()
      });
    }
  }

  if (applied > 0 && typeof globalThis.dispatchEvent === "function" && typeof globalThis.CustomEvent === "function") {
    globalThis.dispatchEvent(new CustomEvent("studyflow:remote-change", {
      detail: { applied, deleted: 0 }
    }));
  }
  return { applied, skipped, errors };
}

async function processJournalEntry(client, ownerId, entry, remoteByKey) {
  const prepared = await prepareJournalChange(entry);
  if (prepared.status === "stale") return { status: "acknowledged" };

  const key = identity(entry.storeName, entry.recordId);
  const remote = remoteByKey.get(key) || null;
  const base = await getSyncJournalMeta(remoteMetaKey(entry.storeName, entry.recordId));
  const baseRevision = Number.isSafeInteger(base?.revision) ? base.revision : null;

  if (entry.operation === "delete") {
    if (!remote && baseRevision === null) return { status: "acknowledged" };
    if (remote?.deleted_at) {
      await saveRemoteMetadata(remote, null);
      return { status: "acknowledged" };
    }
    if (!remote || baseRevision === null || Number(remote.revision) !== baseRevision) {
      await persistConflict(entry, remote, null, "cloud-revision-changed-before-delete");
      return { status: "conflict" };
    }

    const result = await applyRemoteSyncRow(client, ownerId, prepared.row, baseRevision);
    if (result.status === "conflict") {
      await persistConflict(entry, remote, null, "cloud-revision-raced-with-delete");
      return { status: "conflict" };
    }
    if (remote.file_metadata?.storage_path) {
      await removeSyncFile(client, remote.file_metadata.storage_path);
    }
    const storedTombstone = {
      ...prepared.row,
      owner_id: ownerId,
      revision: result.revision,
      file_metadata: null
    };
    remoteByKey.set(key, storedTombstone);
    await setSyncJournalMeta(remoteMetaKey(entry.storeName, entry.recordId), {
      revision: result.revision,
      updatedAt: prepared.row.updated_at,
      deletedAt: prepared.row.deleted_at,
      fingerprint: null
    });
    await setSyncJournalMeta(conflictMetaKey(entry.storeName, entry.recordId), null);
    return { status: "acknowledged" };
  }

  if (remote && !remote.deleted_at) {
    const localFingerprint = prepared.fingerprint;
    const cloudFingerprint = await remoteFingerprint(remote);
    if (localFingerprint === cloudFingerprint) {
      await saveRemoteMetadata(remote, cloudFingerprint);
      return { status: "acknowledged" };
    }
    if (baseRevision === null || Number(remote.revision) !== baseRevision) {
      await persistConflict(entry, remote, localFingerprint, "both-local-and-cloud-have-changed");
      return { status: "conflict" };
    }
  } else if (remote?.deleted_at
    && (baseRevision === null || Number(remote.revision) !== baseRevision)) {
    await persistConflict(entry, remote, prepared.fingerprint, "cloud-record-was-deleted");
    return { status: "conflict" };
  } else if (baseRevision !== null && !remote) {
    await persistConflict(entry, null, prepared.fingerprint, "previously-synced-cloud-record-is-missing");
    return { status: "conflict" };
  }

  const fileMetadata = await uploadSyncFile(client, ownerId, prepared);
  const cloudRow = {
    ...prepared.row,
    file_metadata: fileMetadata
  };
  const expectedRevision = remote ? Number(remote.revision) : null;
  const result = await applyRemoteSyncRow(client, ownerId, cloudRow, expectedRevision);
  if (result.status === "conflict") {
    await persistConflict(entry, remote, prepared.fingerprint, "cloud-revision-raced-with-local-write");
    return { status: "conflict" };
  }

  const storedRow = {
    ...cloudRow,
    owner_id: ownerId,
    revision: result.revision
  };
  await saveRemoteMetadata(storedRow, prepared.fingerprint);
  remoteByKey.set(key, storedRow);
  if (remote?.file_metadata?.storage_path
    && remote.file_metadata.storage_path !== fileMetadata?.storage_path) {
    await removeSyncFile(client, remote.file_metadata.storage_path);
  }
  return { status: "acknowledged" };
}

/**
 * Runs one safe bidirectional cycle. Local reconciliation happens before any
 * cloud bootstrap; remote writes are CAS-protected and conflicts are retained
 * in syncMetadata rather than silently resolved.
 */
export async function runSyncCycle(client, ownerId, options = {}) {
  if (!client || typeof ownerId !== "string" || !ownerId) {
    throw new TypeError("An authenticated Supabase client and user ID are required.");
  }

  const accountBinding = await getSyncJournalMeta(ACCOUNT_BINDING_META_KEY);
  if (accountBinding?.accountId && accountBinding.accountId !== ownerId) {
    throw new Error("هذا الجهاز مرتبط بحساب StudyFlow آخر. لن تُرسل البيانات المحلية إلى حساب مختلف حفاظاً على خصوصيتها.");
  }
  if (!accountBinding?.accountId) {
    await setSyncJournalMeta(ACCOUNT_BINDING_META_KEY, {
      accountId: ownerId,
      boundAt: new Date().toISOString()
    });
  }

  const reconciliation = await reconcileExistingRecords();
  const remoteRows = await fetchRemoteSyncRows(client, ownerId, options);
  const pulled = await pullRemoteRows(client, ownerId, remoteRows);
  const remoteByKey = new Map(remoteRows.map((row) => [identity(row.store_name, row.record_id), row]));

  const claimed = await claimPendingSyncChanges({
    limit: options.batchSize || 20,
    leaseMs: options.leaseMs
  });
  let acknowledged = 0;
  let conflicts = 0;
  let retried = 0;

  for (const entry of claimed) {
    try {
      const outcome = await processJournalEntry(client, ownerId, entry, remoteByKey);
      if (outcome.status === "acknowledged") {
        await acknowledgeSyncChanges([entry.sequence]);
        acknowledged += 1;
      } else {
        await acknowledgeSyncChanges([entry.sequence]);
        conflicts += 1;
      }
    } catch (error) {
      await retrySyncChanges([entry.sequence], error?.message || "Sync failed");
      retried += 1;
    }
  }

  const latestRows = await fetchRemoteSyncRows(client, ownerId, options);
  const latestByKey = new Map(latestRows.map((row) => [identity(row.store_name, row.record_id), row]));
  const refreshed = await pullRemoteRows(client, ownerId, latestRows);
  await setSyncJournalMeta(BOOTSTRAP_META_KEY, {
    completedAt: new Date().toISOString(),
    accountId: ownerId,
    remoteRecordCount: latestRows.length
  });

  return {
    reconciliation,
    pulled: pulled.applied + refreshed.applied,
    skippedRemote: pulled.skipped + refreshed.skipped,
    acknowledged,
    conflicts,
    retried,
    pullErrors: pulled.errors + refreshed.errors,
    journal: await getSyncJournalSnapshot(),
    cloudRecords: latestByKey.size
  };
}

export async function getSyncConflicts() {
  const { openDatabase } = await import("../storage.js");
  const db = await openDatabase();
  const transaction = db.transaction(["syncMetadata"], "readonly");
  const done = new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error || new Error("Could not read sync conflicts."));
    transaction.onerror = () => reject(transaction.error || new Error("Could not read sync conflicts."));
  });
  const request = transaction.objectStore("syncMetadata").getAll();
  let entries = [];
  request.onsuccess = () => { entries = request.result; };
  request.onerror = () => transaction.abort();
  await done;
  return entries
    .filter((entry) => entry.key.startsWith("conflict:") && entry.value)
    .map((entry) => entry.value);
}

export async function resolveSyncConflict(client, ownerId, storeName, recordId, choice) {
  if (!["keep-local", "use-cloud"].includes(choice)) {
    throw new TypeError("Conflict resolution must be keep-local or use-cloud.");
  }
  const binding = await getSyncJournalMeta(ACCOUNT_BINDING_META_KEY);
  if (binding?.accountId && binding.accountId !== ownerId) {
    throw new Error("This device is linked to a different StudyFlow account.");
  }
  const key = conflictMetaKey(storeName, recordId);
  const conflict = await getSyncJournalMeta(key);
  if (!conflict) throw new Error("The requested sync conflict no longer exists.");

  if (choice === "keep-local") {
    const rows = await fetchRemoteSyncRows(client, ownerId);
    const remote = rows.find((row) => row.store_name === storeName && row.record_id === String(recordId));
    if (remote) {
      await saveRemoteMetadata(remote, remote.deleted_at ? null : await remoteFingerprint(remote));
    } else {
      await setSyncJournalMeta(remoteMetaKey(storeName, recordId), null);
    }
    const record = await readSyncRecord(storeName, recordId);
    await enqueueSyncChanges([{
      storeName,
      recordId,
      operation: record ? "upsert" : "delete"
    }]);
  } else {
    const rows = await fetchRemoteSyncRows(client, ownerId);
    const remote = rows.find((row) => row.store_name === storeName && row.record_id === String(recordId));
    if (remote) {
      const files = {};
      if (!remote.deleted_at && remote.file_metadata?.storage_path) {
        files[identity(storeName, recordId)] = await downloadSyncFile(client, remote);
      }
      await applyRemoteSyncBatch([remote], { files });
      await saveRemoteMetadata(remote, remote.deleted_at ? null : await remoteFingerprint(remote));
    } else {
      await deleteLocalSyncRecord(storeName, recordId);
    }
  }
  await setSyncJournalMeta(key, null);
  return true;
}
