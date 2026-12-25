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

revoke all on table public.studyflow_records from anon, authenticated;
grant select, insert, update on table public.studyflow_records to authenticated;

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


-- Compare-and-swap write: prevents concurrent devices from silently overwriting
-- a newer cloud revision. A null expected revision means the row must not exist.
create or replace function public.studyflow_apply_sync_record(
  p_store_name text,
  p_record_id text,
  p_data jsonb,
  p_file_metadata jsonb,
  p_updated_at timestamptz,
  p_deleted_at timestamptz,
  p_expected_revision bigint
)
returns table(applied boolean, revision bigint, current_revision bigint)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_revision bigint;
begin
  if auth.uid() is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;

  if p_expected_revision is null then
    insert into public.studyflow_records (
      owner_id, store_name, record_id, data, file_metadata,
      updated_at, deleted_at, revision
    )
    values (
      auth.uid(), p_store_name, p_record_id, p_data, p_file_metadata,
      coalesce(p_updated_at, now()), p_deleted_at, 1
    )
    on conflict (owner_id, store_name, record_id) do nothing
    returning revision into v_revision;
  else
    update public.studyflow_records as current_record
       set data = p_data,
           file_metadata = p_file_metadata,
           updated_at = coalesce(p_updated_at, now()),
           deleted_at = p_deleted_at,
           revision = current_record.revision + 1
     where current_record.owner_id = auth.uid()
       and current_record.store_name = p_store_name
       and current_record.record_id = p_record_id
       and current_record.revision = p_expected_revision
    returning current_record.revision into v_revision;
  end if;

  if v_revision is not null then
    return query select true, v_revision, v_revision;
    return;
  end if;

  select r.revision into v_revision
    from public.studyflow_records r
   where r.owner_id = auth.uid()
     and r.store_name = p_store_name
     and r.record_id = p_record_id;

  return query select false, null::bigint, v_revision;
end;
$$;

revoke all on function public.studyflow_apply_sync_record(
  text, text, jsonb, jsonb, timestamptz, timestamptz, bigint
) from public, anon;

grant execute on function public.studyflow_apply_sync_record(
  text, text, jsonb, jsonb, timestamptz, timestamptz, bigint
) to authenticated;
