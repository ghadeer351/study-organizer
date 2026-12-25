# StudyFlow cloud sync activation

Cloud sync remains disabled until Google OAuth is configured and the release
checks below have passed. Local IndexedDB remains the source of truth until
the user explicitly starts the first sync after downloading a backup.

## Supabase project — completed

- Project: `studyflow` (`soktzjmatwsuzdlbmlba`), region `eu-west-1`.
- Applied migration: `complete_studyflow_sync_schema`.
- Applied migration: `remove_unused_sync_delete_policy`.
- `public.studyflow_records` exists, has RLS enabled, and includes
  `file_metadata`.
- `studyflow-files` bucket exists, is private, and has a 50 MB limit.
- `studyflow_apply_sync_record` RPC exists and is granted to authenticated users.
- RLS checks owner identity for rows and per-user folder paths for files.
- Anonymous table access and direct table deletes are not granted.
- Supabase warning-level advisor checks are clear after removing the unused
  delete policy.

## Google OAuth — still required

- Enable Google as an Auth provider in Supabase.
- Create or select a Google OAuth client in Google Cloud Console.
- Add this callback URI to the Google OAuth client's authorized redirect URIs:
  `https://soktzjmatwsuzdlbmlba.supabase.co/auth/v1/callback`.
- Configure this app URL as the Supabase Site URL and allowed redirect:
  `https://ghadeer351.github.io/study-organizer/`.
- Keep the Google OAuth client secret in Supabase Auth provider settings only;
  never place it in this repository or browser code.

## Browser client

- Supabase project URL and its public publishable key are configured in
  `js/sync/config.js`.
- `STUDYFLOW_SYNC_CONFIG.enabled` deliberately remains `false` until Google
  OAuth is confirmed working.
- The Supabase SDK remains lazy-loaded from the explicit sign-in flow; no
  cloud requests should occur before a user signs in.

## First-device safety test

1. On the laptop, export a StudyFlow database backup and verify that the file
   downloads before signing in.
2. Sign in with Google and start the first sync from the laptop containing the
   original IndexedDB data.
3. Verify subjects, lectures, grades, appointments, lecture content and every
   attachment category in Supabase.
4. Sign in on the phone with the same Google account and verify the data and
   files download.
5. Make one small test change on the phone and verify it appears on the laptop.
6. Test a deletion and confirm it is represented by a tombstone.
7. Test a same-record edit on both devices and confirm the conflict is shown
   instead of silently overwriting either copy.
8. Sign out on one device and verify its local data remains available.

## Release boundary

Do not merge this branch into `main` or publish it until Google OAuth is
configured and the first-device, second-device, attachment, deletion, and
conflict tests above pass.
