/**
 * Supabase transport primitives for StudyFlow.
 *
 * The application supplies an authenticated Supabase client. This module
 * never creates credentials, reads secrets, or enables synchronization.
 */

import { hashBlob } from "./core.js";

const TABLE = "studyflow_records";
const BUCKET = "studyflow-files";
const PAGE_SIZE = 500;

function assertClient(client) {
  if (!client?.from || !client?.storage?.from || !client?.rpc) {
    throw new TypeError("An authenticated Supabase client is required.");
  }
}

function assertOwnerId(ownerId) {
  if (typeof ownerId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(ownerId)) {
    throw new TypeError("A valid authenticated user ID is required.");
  }
}

function assertPreparedRecord(prepared) {
  if (!prepared?.row?.store_name || !prepared.row.record_id) {
    throw new TypeError("A prepared StudyFlow record is required.");
  }
}

function storagePath(ownerId, storeName, recordId, sha256) {
  return `${ownerId}/${encodeURIComponent(storeName)}/${encodeURIComponent(recordId)}/${sha256}`;
}

function throwIfError(result, action) {
  if (result?.error) {
    const error = new Error(`${action}: ${result.error.message || "Supabase request failed"}`);
    error.cause = result.error;
    throw error;
  }
  return result?.data;
}

/**
 * Uploads a file to a deterministic private per-user path and returns the
 * metadata to persist alongside its record. Re-uploading identical bytes is
 * idempotent.
 */
export async function uploadSyncFile(client, ownerId, prepared) {
  assertClient(client);
  assertOwnerId(ownerId);
  assertPreparedRecord(prepared);
  if (!prepared.file?.blob) return null;

  const actualHash = await hashBlob(prepared.file.blob);
  if (actualHash !== prepared.file.sha256) {
    throw new Error("Local attachment changed after it was fingerprinted.");
  }

  const path = storagePath(ownerId, prepared.row.store_name, prepared.row.record_id, actualHash);
  const result = await client.storage.from(BUCKET).upload(path, prepared.file.blob, {
    upsert: true,
    contentType: prepared.file.mimeType,
    cacheControl: "3600"
  });
  throwIfError(result, "Could not upload StudyFlow attachment");

  return {
    file_name: prepared.file.fileName,
    mime_type: prepared.file.mimeType,
    size: prepared.file.size,
    sha256: actualHash,
    storage_path: path
  };
}

/** Downloads and verifies a private object before it can enter IndexedDB. */
export async function downloadSyncFile(client, row) {
  assertClient(client);
  const metadata = row?.file_metadata;
  if (!metadata?.storage_path || !metadata?.sha256) {
    throw new TypeError("Remote file metadata is incomplete.");
  }
  if (!metadata.storage_path.startsWith(`${row.owner_id}/`)) {
    throw new Error("Remote file path does not belong to the record owner.");
  }

  const result = await client.storage.from(BUCKET).download(metadata.storage_path);
  const blob = throwIfError(result, "Could not download StudyFlow attachment");
  if (!(blob instanceof Blob)) throw new TypeError("Supabase returned an invalid file payload.");
  if (blob.size !== Number(metadata.size)) throw new Error("Downloaded attachment size mismatch.");
  if (await hashBlob(blob) !== metadata.sha256) throw new Error("Downloaded attachment SHA-256 mismatch.");
  return blob;
}

/**
 * Reads every row for the authenticated account in stable pages. RLS remains
 * the authorization boundary; owner_id is also supplied as a defensive filter.
 */
export async function fetchRemoteSyncRows(client, ownerId, options = {}) {
  assertClient(client);
  assertOwnerId(ownerId);
  const pageSize = Math.max(1, Math.min(PAGE_SIZE, Number(options.pageSize) || PAGE_SIZE));
  const rows = [];
  let from = 0;

  while (true) {
    let query = client.from(TABLE).select("*").eq("owner_id", ownerId)
      .order("updated_at", { ascending: true })
      .order("store_name", { ascending: true })
      .order("record_id", { ascending: true })
      .range(from, from + pageSize - 1);
    if (options.updatedAfter) query = query.gt("updated_at", options.updatedAfter);
    const page = throwIfError(await query, "Could not fetch StudyFlow cloud records") || [];
    rows.push(...page);
    if (page.length < pageSize) break;
    from += pageSize;
  }
  return rows;
}

/**
 * Atomically writes one row using the SQL compare-and-swap RPC. expectedRevision
 * is null only when the caller has confirmed that no cloud row exists.
 */
export async function applyRemoteSyncRow(client, ownerId, row, expectedRevision = null) {
  assertClient(client);
  assertOwnerId(ownerId);
  if (!row?.store_name || !row.record_id) throw new TypeError("A valid cloud row is required.");
  if (expectedRevision !== null && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1)) {
    throw new TypeError("Expected cloud revision must be a positive integer or null.");
  }

  const result = await client.rpc("studyflow_apply_sync_record", {
    p_store_name: row.store_name,
    p_record_id: String(row.record_id),
    p_data: row.data,
    p_file_metadata: row.file_metadata || null,
    p_updated_at: row.updated_at,
    p_deleted_at: row.deleted_at || null,
    p_expected_revision: expectedRevision
  });
  const data = throwIfError(result, "Could not apply StudyFlow cloud record");
  const outcome = Array.isArray(data) ? data[0] : data;
  if (!outcome?.applied) {
    return { status: "conflict", currentRevision: outcome?.current_revision ?? null };
  }
  return { status: "applied", revision: Number(outcome.revision) };
}

export async function removeSyncFile(client, storagePathValue) {
  assertClient(client);
  if (typeof storagePathValue !== "string" || !storagePathValue) return false;
  const result = await client.storage.from(BUCKET).remove([storagePathValue]);
  throwIfError(result, "Could not remove StudyFlow attachment");
  return true;
}

export const SYNC_TRANSPORT_CONFIG = Object.freeze({
  table: TABLE,
  bucket: BUCKET,
  pageSize: PAGE_SIZE
});
