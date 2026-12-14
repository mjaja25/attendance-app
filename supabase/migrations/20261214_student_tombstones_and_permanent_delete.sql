-- Migration: Deletion tombstones & atomic permanent delete RPC for archived students
-- with zero attendance records (Admin only). Replicates deletions cleanly to offline devices.

begin;

create table if not exists public.deletion_tombstones (
  id text primary key, -- deterministic: `${table_name}__${record_id}`
  table_name text not null check (table_name in ('students')),
  record_id text not null,
  deleted_by text not null default 'Admin',
  deleted_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

create unique index if not exists idx_deletion_tombstones_target_unique
  on public.deletion_tombstones (table_name, record_id);

create index if not exists idx_deletion_tombstones_server_updated_at
  on public.deletion_tombstones (server_updated_at);

drop trigger if exists set_server_updated_at on public.deletion_tombstones;
create trigger set_server_updated_at
  before insert or update on public.deletion_tombstones
  for each row execute function private.set_server_updated_at();

alter table public.deletion_tombstones enable row level security;
revoke all on public.deletion_tombstones from public, anon;
grant select on public.deletion_tombstones to authenticated;

drop policy if exists "tombstones_select_active" on public.deletion_tombstones;
create policy "tombstones_select_active"
  on public.deletion_tombstones
  for select
  to authenticated
  using ((select private.is_active_faculty()));

-- Revoke direct DELETE on public.students so permanent deletions always validate
-- archive status, name confirmation, zero attendance records, and emit a tombstone.
revoke delete on public.students from authenticated;
drop policy if exists "faculty_rw_students" on public.students;

drop policy if exists "students_select_active" on public.students;
create policy "students_select_active"
  on public.students
  for select
  to authenticated
  using ((select private.is_active_faculty()));

drop policy if exists "students_insert_active" on public.students;
create policy "students_insert_active"
  on public.students
  for insert
  to authenticated
  with check ((select private.is_active_faculty()));

drop policy if exists "students_update_active" on public.students;
create policy "students_update_active"
  on public.students
  for update
  to authenticated
  using ((select private.is_active_faculty()))
  with check ((select private.is_active_faculty()));

create or replace function public.delete_archived_student_permanently(
  p_student_id text,
  p_confirm_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  stu public.students%rowtype;
  existing_tombstone public.deletion_tombstones%rowtype;
  rec_count bigint := 0;
  admin_name text := 'Admin';
  tombstone_id text := 'students__' || trim(coalesce(p_student_id, ''));
  saved_tombstone public.deletion_tombstones%rowtype;
begin
  if not (select private.is_admin_faculty()) then
    raise exception 'Only active administrators can permanently delete archived students.';
  end if;

  if trim(coalesce(p_student_id, '')) = '' then
    raise exception 'Student ID is required.';
  end if;

  select * into stu
  from public.students
  where id = p_student_id
  for update;

  if not found then
    select * into existing_tombstone
    from public.deletion_tombstones
    where table_name = 'students'
      and record_id = p_student_id;
    if found then
      return jsonb_build_object(
        'ok', true,
        'already_deleted', true,
        'tombstone', to_jsonb(existing_tombstone)
      );
    end if;
    raise exception 'Student not found.';
  end if;

  if stu.is_archived is distinct from true then
    raise exception 'Archive the student before permanently deleting them.';
  end if;

  if lower(trim(coalesce(p_confirm_name, ''))) <> lower(trim(stu.name)) then
    raise exception 'Confirmation name does not match "%".', stu.name;
  end if;

  select count(*) into rec_count
  from public.attendance_records ar
  where ar.student_id = stu.id;

  if rec_count > 0 then
    raise exception 'Cannot permanently delete: student has % attendance record(s). Keep them archived to preserve history.', rec_count;
  end if;

  select coalesce(nullif(trim(fp.display_name), ''), 'Admin')
  into admin_name
  from public.faculty_profiles fp
  where fp.id = (select auth.uid());

  update public.subjects s
  set
    elective_student_ids = coalesce((
      select jsonb_agg(elem)
      from jsonb_array_elements_text(s.elective_student_ids) as elem
      where elem <> stu.id
    ), '[]'::jsonb),
    updated_at = now(),
    updated_by = admin_name
  where s.elective_student_ids ? stu.id;

  insert into public.deletion_tombstones (
    id, table_name, record_id, deleted_by, deleted_at
  )
  values (
    tombstone_id, 'students', stu.id, admin_name, now()
  )
  on conflict (table_name, record_id) do update
  set
    deleted_by = excluded.deleted_by,
    deleted_at = now()
  returning * into saved_tombstone;

  delete from public.students where id = stu.id;

  return jsonb_build_object(
    'ok', true,
    'already_deleted', false,
    'tombstone', to_jsonb(saved_tombstone)
  );
end;
$$;

revoke all on function public.delete_archived_student_permanently(text, text) from public, anon;
grant execute on function public.delete_archived_student_permanently(text, text) to authenticated;

commit;
