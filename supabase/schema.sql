-- StudyFlow cloud sync foundation
-- Run this in Supabase SQL Editor after creating a project.
-- Existing IndexedDB data is NOT touched by this migration.

create table if not exists public.studyflow_records (
  owner_id uuid not null references auth.users(id) on delete cascade,
  store_name text not null check (store_name in (
    'subjects','lectures','grades','attachments',
    'subjectCourseAttachments','subjectCourseFiles',
    'legacyRecords','appointments','lectureContents','secondaryAttachments'
  )),
  record_id text not null,
  data jsonb,
  file_metadata jsonb,
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  revision bigint not null default 1,
  primary key (owner_id, store_name, record_id)
);

create index if not exists studyflow_records_owner_updated_idx
  on public.studyflow_records (owner_id, updated_at desc);

alter table public.studyflow_records enable row level security;

drop policy if exists "Users can read their StudyFlow records" on public.studyflow_records;
create policy "Users can read their StudyFlow records"
  on public.studyflow_records for select
  to authenticated using (auth.uid() = owner_id);

drop policy if exists "Users can insert their StudyFlow records" on public.studyflow_records;
create policy "Users can insert their StudyFlow records"
  on public.studyflow_records for insert
  to authenticated with check (auth.uid() = owner_id);

drop policy if exists "Users can update their StudyFlow records" on public.studyflow_records;
create policy "Users can update their StudyFlow records"
  on public.studyflow_records for update
  to authenticated using (auth.uid() = owner_id)
  with check (auth.uid() = owner_id);

drop policy if exists "Users can delete their StudyFlow records" on public.studyflow_records;
create policy "Users can delete their StudyFlow records"
  on public.studyflow_records for delete
  to authenticated using (auth.uid() = owner_id);

-- Private bucket: object names must begin with the authenticated user's UUID.
insert into storage.buckets (id, name, public, file_size_limit)
values ('studyflow-files', 'studyflow-files', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = 52428800;

drop policy if exists "Users can read their StudyFlow files" on storage.objects;
create policy "Users can read their StudyFlow files"
  on storage.objects for select to authenticated
  using (bucket_id = 'studyflow-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can upload their StudyFlow files" on storage.objects;
create policy "Users can upload their StudyFlow files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'studyflow-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can update their StudyFlow files" on storage.objects;
create policy "Users can update their StudyFlow files"
  on storage.objects for update to authenticated
  using (bucket_id = 'studyflow-files' and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'studyflow-files' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "Users can delete their StudyFlow files" on storage.objects;
create policy "Users can delete their StudyFlow files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'studyflow-files' and (storage.foldername(name))[1] = auth.uid()::text);


-- Idempotent upgrade for projects where the initial table was already created.
alter table public.studyflow_records
  add column if not exists file_metadata jsonb;
