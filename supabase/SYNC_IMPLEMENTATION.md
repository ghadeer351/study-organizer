# StudyFlow sync implementation notes

## Current state

The application remains local-first and continues to use IndexedDB as its only active data store. The sync foundation and journal are not connected to Supabase, make no network requests, and do not enable sync.

## IndexedDB inventory

The existing `StudyFlowDB` version 10 stores remain unchanged. Version 11 is an additive upgrade that creates only two new stores:

- `syncJournal`: durable queue of record keys and upsert/delete operations.
- `syncMetadata`: small sync bootstrap/checkpoint metadata.

No existing object store, key path, record, or attachment is deleted or rewritten by this upgrade. Backup and restore support includes version 11 and both new metadata stores; restoring a version 8–10 backup clears the newer journal metadata so the next reconciliation can inventory the restored records.

## Atomic mutation journal

Every application write transaction now includes the journal stores. A mutation appends its journal entry in the same IndexedDB transaction as the original write. If either the data mutation or journal write fails, the whole transaction aborts.

Journal entries contain only the store name, record key, operation, origin, timestamp, and retry state. They never duplicate record payloads or Blob/PDF bytes.

Covered operations include subjects and their generated appointments; lectures and primary attachments; course files; secondary attachments and renames; grades; appointments; extracted lecture text; and cascading deletions for subjects, lectures, and sections.

## Local-only data

The `settings` store is intentionally excluded from sync. It may contain browser-specific values such as file-system directory handles and local preferences. The sync manifest retains the store inventory for auditing, but `settings` is marked non-syncable and rejected by the journal API.

## Data adapter

`js/sync/adapter.js` reads one local record by its actual IndexedDB key path and converts it into the `studyflow_records` column shape (`store_name`, `record_id`, `data`, `updated_at`, `deleted_at`, `revision`). It converts dates to ISO strings, rejects unsupported/cyclic values and nested binary data, and computes a deterministic SHA-256 fingerprint. The three file stores keep their Blob separate from the JSON row; the adapter returns a file descriptor with size, MIME type, name, and SHA-256 for a future private Storage upload. Restoring a file record requires the downloaded Blob and validates both size and optional SHA-256 before returning a record suitable for IndexedDB. Tombstones use `data: null` and `deleted_at`; missing records for stale upsert entries are reported as stale rather than being misinterpreted as deletes. `prepareRemoteSyncBatch()` validates an entire incoming batch and all required file bytes before any write begins. `applyRemoteSyncBatch()` then applies the prepared batch in one IndexedDB transaction, records remote revision metadata separately, and refuses to overwrite a record with a pending or leased local journal entry. Remote writes do not create local journal entries, preventing sync echo loops.

The adapter remains transport-independent: it performs no network requests and is not connected to application startup.

## Legacy-record reconciliation

Before the first cloud bootstrap, call `reconcileExistingRecords()` once. It scans primary keys across all syncable stores using key cursors (so it does not deserialize PDF/Blob payloads), checks the compound journal index, and appends an upsert pointer only when that record has no journal entry. The scan, generated entries, and completion marker are committed in one IndexedDB readwrite transaction. If the transaction aborts, neither the generated entries nor the completion marker are committed; a later run safely retries. The marker makes subsequent calls no-ops, preventing acknowledged records from being re-enqueued on every startup.

## Journal lifecycle

1. A local mutation commits together with its pending journal entry.
2. A future sync worker claims pending entries using a time-limited lease.
3. After successful remote application, the worker acknowledges and removes those entries.
4. On network or server failure, the worker returns entries to pending with a bounded error message.
5. Expired processing leases are eligible for recovery after a tab/browser crash.

## Safety rules

- Do not replace or recreate the existing `StudyFlowDB`; version 11 is additive only.
- Keep file bytes separate from JSON records; upload them to private object storage and store only object paths and verified hashes in database rows.
- Do not overwrite equal-version records when fingerprints differ. Mark them as conflicts for explicit resolution.
- The first cloud bootstrap must be an explicit, one-time laptop-to-cloud import after a fresh backup.
- An empty device must never be allowed to replace a populated cloud account.
- Keep cloud sync disabled until authentication, storage policies, data adapters, bootstrap, and restore tests are complete.

## Remaining implementation

1. Implement Supabase Auth and a per-user transport adapter.
2. Implement private file upload/download with SHA-256 verification and deterministic per-user object paths.
3. Implement bootstrap, bidirectional sync, tombstone application, revision increments, and conflict review.
4. Implement the authenticated Supabase transport and private file object lifecycle.
5. Implement bootstrap, cursor-based bidirectional sync, revision-safe conflict handling, and sync status UI.
6. Add browser-level IndexedDB transaction tests and complete a backed-up laptop-first bootstrap before enabling sync.
