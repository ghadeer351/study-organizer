/**
 * Sync primitives for StudyFlow.
 *
 * This module is deliberately isolated from the application and IndexedDB schema.
 * It does not authenticate, contact Supabase, write local records, or enable sync.
 */

export const SYNC_STORE_DEFINITIONS = Object.freeze({
  subjects: Object.freeze({ keyPath: "id", files: false }),
  lectures: Object.freeze({ keyPath: "id", files: false }),
  grades: Object.freeze({ keyPath: "id", files: false }),
  attachments: Object.freeze({ keyPath: "lectureId", files: true }),
  subjectCourseAttachments: Object.freeze({ keyPath: "subjectId", files: false }),
  subjectCourseFiles: Object.freeze({ keyPath: "id", files: true }),
  settings: Object.freeze({ keyPath: "id", files: false, syncable: false }),
  legacyRecords: Object.freeze({ keyPath: "id", files: false }),
  appointments: Object.freeze({ keyPath: "id", files: false }),
  lectureContents: Object.freeze({ keyPath: "lectureId", files: false }),
  secondaryAttachments: Object.freeze({ keyPath: "id", files: true })
});

export const SYNC_STORE_NAMES = Object.freeze(Object.keys(SYNC_STORE_DEFINITIONS));
export const SYNCABLE_STORE_NAMES = Object.freeze(
  SYNC_STORE_NAMES.filter((name) => SYNC_STORE_DEFINITIONS[name].syncable !== false)
);
export const SYNC_FILE_STORE_NAMES = Object.freeze(
  SYNC_STORE_NAMES.filter((name) => SYNC_STORE_DEFINITIONS[name].files)
);

function assertStoreName(storeName) {
  if (!Object.hasOwn(SYNC_STORE_DEFINITIONS, storeName)) {
    throw new TypeError(`Unsupported StudyFlow store: ${String(storeName)}`);
  }
}

export function getSyncRecordId(storeName, record) {
  assertStoreName(storeName);
  const keyPath = SYNC_STORE_DEFINITIONS[storeName].keyPath;
  const value = record?.[keyPath];
  if ((typeof value !== "string" && typeof value !== "number") || String(value).length === 0) {
    throw new TypeError(`Record in ${storeName} has no valid ${keyPath} key.`);
  }
  return String(value);
}

/**
 * Separates JSON-safe record metadata from its optional binary payload.
 * The Blob is returned untouched so a future Storage adapter can upload it
 * independently and replace it with a storage object path.
 */
export function splitSyncRecord(storeName, record) {
  assertStoreName(storeName);
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new TypeError("A sync record must be an object.");
  }

  const recordId = getSyncRecordId(storeName, record);
  const { blob, ...data } = record;
  if (blob !== undefined && !(blob instanceof Blob)) {
    throw new TypeError(`The binary payload for ${storeName}/${recordId} is not a Blob.`);
  }
  if (blob && !SYNC_STORE_DEFINITIONS[storeName].files) {
    throw new TypeError(`Unexpected binary payload in non-file store: ${storeName}`);
  }

  return Object.freeze({
    storeName,
    recordId,
    data,
    blob: blob || null
  });
}

export function compareSyncVersions(local, remote) {
  if (!local || !remote) return "conflict";

  const localRevision = Number.isSafeInteger(local.revision) ? local.revision : null;
  const remoteRevision = Number.isSafeInteger(remote.revision) ? remote.revision : null;

  if (localRevision !== null && remoteRevision !== null && localRevision !== remoteRevision) {
    return localRevision > remoteRevision ? "local-newer" : "remote-newer";
  }

  const localTime = Date.parse(local.updatedAt || "");
  const remoteTime = Date.parse(remote.updatedAt || "");
  if (Number.isFinite(localTime) && Number.isFinite(remoteTime) && localTime !== remoteTime) {
    return localTime > remoteTime ? "local-newer" : "remote-newer";
  }

  if (local.fingerprint && remote.fingerprint && local.fingerprint === remote.fingerprint) {
    return "same";
  }

  // Equal or missing version metadata is not proof that either copy is safe to overwrite.
  return "conflict";
}

export async function hashBlob(blob) {
  if (!(blob instanceof Blob)) throw new TypeError("hashBlob expects a Blob.");
  if (!globalThis.crypto?.subtle) {
    throw new Error("Secure file hashing is unavailable in this browser.");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function describeSyncFile(storeName, record) {
  const separated = splitSyncRecord(storeName, record);
  if (!separated.blob) return null;

  return Object.freeze({
    storeName,
    recordId: separated.recordId,
    fileName: String(record.fileName || "attachment"),
    mimeType: String(record.mimeType || separated.blob.type || "application/octet-stream"),
    size: separated.blob.size,
    sha256: await hashBlob(separated.blob)
  });
}
