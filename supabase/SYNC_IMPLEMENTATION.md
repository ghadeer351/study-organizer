# StudyFlow sync implementation notes

## Current state

The application remains local-first and continues to use IndexedDB as its only active data store. The sync foundation in `js/sync/core.js` and the durable journal in `js/sync/journal.js` are isolated modules. They make no network requests and are not wired into application mutations or startup.

## Local databases

- `StudyFlowDB` version 10 remains unchanged and continues to own all user records and files.
- `StudyFlowSyncDB` version 1 is a separate, disposable sync-metadata database. It contains a journal queue and a small metadata store. It does not migrate, copy, or delete user records.
- Journal entries contain only a store name, record key, operation, and retry metadata. File bytes and record payloads are not duplicated into the journal.

## Journal lifecycle

1. A successful local mutation will enqueue an `upsert` or `delete` pointer.
2. A future sync worker claims pending entries using a time-limited lease.
3. After successful remote application, the worker acknowledges and removes those entries.
4. On network or server failure, the worker returns entries to pending with a bounded error message.
5. Expired processing leases are eligible for recovery after a tab/browser crash.

## Safety rules

- Do not bump or recreate the existing `StudyFlowDB` schema to add cloud sync metadata.
- Keep file bytes separate from JSON records; upload them to private object storage and store only object paths and verified hashes in database rows.
- Do not overwrite equal-version records when fingerprints differ. Mark them as conflicts for explicit resolution.
- The first cloud bootstrap must be an explicit, one-time laptop-to-cloud import after a fresh backup.
- An empty device must never be allowed to replace a populated cloud account.
- Keep cloud sync disabled until authentication, storage policies, data adapters, bootstrap, and restore tests are complete.

## Remaining implementation

1. Connect successful storage mutations and cascaded deletions to the journal.
2. Add a reconciliation scan to recover a mutation if the browser closes between local commit and journal enqueue.
3. Implement Supabase Auth and a per-user data adapter.
4. Implement private file upload/download with SHA-256 verification.
5. Implement bootstrap, bidirectional sync, tombstones, and conflict review.
6. Add sync status UI and run browser-level tests before enabling it.
