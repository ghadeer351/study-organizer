import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const schema = await readFile(new URL("../supabase/schema.sql", import.meta.url), "utf8");

test("cloud records are owner-scoped and inaccessible to anonymous users", () => {
  assert.match(schema, /alter table public\.studyflow_records enable row level security/i);
  assert.match(schema, /auth\.uid\(\) = owner_id/i);
  assert.match(schema, /revoke all on table public\.studyflow_records from anon, authenticated/i);
  assert.match(schema, /grant select, insert, update on table public\.studyflow_records to authenticated/i);
});

test("sync RPC uses insert-only for a new record and revision-checked update for an existing record", () => {
  const rpc = schema.slice(schema.indexOf("create or replace function public.studyflow_apply_sync_record"));
  assert.match(rpc, /if p_expected_revision is null then[\s\S]*?on conflict \(owner_id, store_name, record_id\) do nothing[\s\S]*?else[\s\S]*?update public\.studyflow_records[\s\S]*?current_record\.revision = p_expected_revision/i);
  assert.match(rpc, /revoke all on function public\.studyflow_apply_sync_record[\s\S]*?from public, anon/i);
  assert.match(rpc, /to authenticated/i);
  assert.doesNotMatch(rpc, /on conflict \(owner_id, store_name, record_id\) do update/i);
});
