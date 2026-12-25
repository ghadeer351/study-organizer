# StudyFlow sync implementation notes

## Current state

The application remains local-first and continues to use IndexedDB as its only active data store. The sync foundation in `js/sync/core.js` is intentionally not wired into startup or user mutations yet. It makes no network requests and cannot modify user data.

## IndexedDB inventory

The sync manifest mirrors the current database version 10 stores and their real key paths:

| Store | Key path | Binary payload |
| --- | --- | --- |
| subjects | id | No |
| lectures | id | No |
| grades | id | No |
| attachments | lectureId | Yes |
| subjectCourseAttachments | subjectId | No |
| subjectCourseFiles | id | Yes |
| settings | id | No |
| legacyRecords | id | No |
| appointments | id | No |
| lectureContents | lectureId | No |
| secondaryAttachments | id | Yes |

## Safety rules

- Do not bump or recreate the IndexedDB schema to add cloud sync metadata.
- Keep file bytes separate from JSON records; upload them to private object storage and store only object paths and verified hashes in database rows.
- Do not overwrite equal-version records when fingerprints differ. Mark them as conflicts for explicit resolution.
- The first cloud bootstrap must be an explicit, one-time laptop-to-cloud import after a fresh backup.
- An empty device must never be allowed to replace a populated cloud account.
- Keep cloud sync disabled until authentication, storage policies, data adapters, and restore tests are complete.

## Remaining implementation

1. Add an IndexedDB-backed sync journal without changing existing user stores.
2. Connect existing storage mutations to the journal, including cascaded deletions.
3. Implement Supabase Auth and a per-user data adapter.
4. Implement private file upload/download with SHA-256 verification.
5. Implement bootstrap, bidirectional sync, tombstones, and conflict review.
6. Add sync status UI and run browser-level tests before enabling it.
