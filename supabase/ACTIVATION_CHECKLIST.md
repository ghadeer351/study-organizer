# StudyFlow cloud sync activation

This repository is intentionally safe to run without cloud sync. Do not enable
`STUDYFLOW_SYNC_CONFIG.enabled` until every item below is complete.

## Supabase project

- Project URL is configured in `js/sync/config.js`.
- Run `supabase/schema.sql` once in the Supabase SQL Editor.
- Confirm the `studyflow_records` table exists and RLS is enabled.
- Confirm the private `studyflow-files` bucket exists with a 50 MB limit.
- Confirm the `studyflow_apply_sync_record` RPC is available to authenticated users.

## Google OAuth

- Enable Google as an Auth provider in Supabase.
- Create or select a Google OAuth client in Google Cloud Console.
- Add the Supabase callback URL shown by the Auth provider settings to the
  Google OAuth client's authorized redirect URIs.
- Configure the app's GitHub Pages URL as a Supabase Site URL / allowed redirect.
- Add any local development URL only if local browser testing is required.
- Keep the Google OAuth client secret in Supabase Auth provider settings only;
  never place it in this repository or browser code.

## Browser client

- Copy the Supabase publishable key (never a service-role or secret key) into
  `STUDYFLOW_SYNC_CONFIG.publishableKey`.
- Set `STUDYFLOW_SYNC_CONFIG.enabled` to `true` only after schema and OAuth
  configuration have been verified.
- Keep the SDK lazy-loaded from the explicit auth flow; no cloud requests should
  occur before a user has signed in.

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

Cloud activation, Google provider secrets, and real two-device validation are
external setup steps. Do not merge this branch into `main` or publish it until
the tests above pass.
