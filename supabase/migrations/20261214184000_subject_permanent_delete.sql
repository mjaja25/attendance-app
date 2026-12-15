-- Migration: Track subject creators & allow Admins and subject creators to permanently delete
-- archived subjects that have zero saved attendance registers, with deletion tombstones
-- so offline devices drop deleted subjects cleanly on their next sync.

begin;

-- 1. Track immutable subject creator UUID (server-enforced on INSERT/UPDATE)
alter table public.subjects
  add column if not exists created_by_user_id uuid references public.faculty_profiles(id) on delete set null;

create index if not exists idx_subjects_created_by_user
  on public.subjects (created_by_user_id)
  where created_by_user_id is not null;

-- Backfill pre-existing subjects using assigned_faculty_user_id or an unambiguous
-- display_name match on updated_by (only when exactly 1 faculty profile matches).
-- Bump updated_at so devices with cached pre-migration rows accept the backfill on next pull.
update public.subjects s
set
  created_by_user_id = coalesce(
    s.assigned_faculty_user_id,
    (
      select fp.id
      from public.faculty_profiles fp
      where lower(trim(fp.display_name)) = lower(trim(s.updated_by))
      limit 1
    )
  ),
  updated_at = greatest(s.updated_at + interval '1 millisecond', now())
where s.created_by_user_id is null
  and (
    s.assigned_faculty_user_id is not null
    or (
      select count(*)
      from public.faculty_profiles fp
      where lower(trim(fp.display_name)) = lower(trim(s.updated_by))
    ) = 1
  );

create or replace function private.guard_subject_creator()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if (select auth.uid()) is not null then
      new.created_by_user_id := (select auth.uid());
    end if;
  elsif tg_op = 'UPDATE' then
    if (select auth.uid()) is not null then
      new.created_by_user_id := old.created_by_user_id;
    end if;
  end if;
  return new;
end;
$$;

revoke execute on function private.guard_subject_creator() from public, anon;

drop trigger if exists guard_subject_creator on public.subjects;
create trigger guard_subject_creator
  before insert or update on public.subjects
  for each row execute function private.guard_subject_creator();

-- 2. Allow 'subjects' tombstones alongside 'students'
alter table public.deletion_tombstones
  drop constraint if exists deletion_tombstones_table_name_check;

alter table public.deletion_tombstones
  add constraint deletion_tombstones_table_name_check
  check (table_name in ('students', 'subjects'));

-- 3. Revoke direct DELETE on public.subjects so deletions always enforce
--    admin/creator authorization, archive status, confirmation name, zero attendance
--    registers, and emit a deletion tombstone.
revoke delete on public.subjects from authenticated;
drop policy if exists "faculty_rw_subjects" on public.subjects;

drop policy if exists "subjects_select_active" on public.subjects;
create policy "subjects_select_active"
  on public.subjects
  for select
  to authenticated
  using ((select private.is_active_faculty()));

drop policy if exists "subjects_insert_active" on public.subjects;
create policy "subjects_insert_active"
  on public.subjects
  for insert
  to authenticated
  with check ((select private.is_active_faculty()));

drop policy if exists "subjects_update_active" on public.subjects;
create policy "subjects_update_active"
  on public.subjects
  for update
  to authenticated
  using ((select private.is_active_faculty()))
  with check ((select private.is_active_faculty()));

-- 4. Atomic permanent delete RPC for archived subjects with zero attendance registers
--    (Active Admin or the subject's creator only). Locks the subject row FOR UPDATE
--    so concurrent attendance_sessions inserts cannot race with deletion.
create or replace function public.delete_archived_subject_permanently(
  p_subject_id text,
  p_confirm_name text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  subj public.subjects%rowtype;
  existing_tombstone public.deletion_tombstones%rowtype;
  session_count bigint := 0;
  actor_name text := 'Faculty';
  tombstone_id text := 'subjects__' || trim(coalesce(p_subject_id, ''));
  saved_tombstone public.deletion_tombstones%rowtype;
begin
  if not (select private.is_active_faculty()) then
    raise exception 'Only active faculty members can permanently delete archived subjects.';
  end if;

  if trim(coalesce(p_subject_id, '')) = '' then
    raise exception 'Subject ID is required.';
  end if;

  select * into subj
  from public.subjects
  where id = p_subject_id
  for update;

  if not found then
    select * into existing_tombstone
    from public.deletion_tombstones
    where table_name = 'subjects'
      and record_id = p_subject_id;
    if found then
      return jsonb_build_object(
        'ok', true,
        'already_deleted', true,
        'tombstone', to_jsonb(existing_tombstone)
      );
    end if;
    raise exception 'Subject not found.';
  end if;

  if not (
    (select private.is_admin_faculty())
    or (
      subj.created_by_user_id is not null
      and subj.created_by_user_id = (select auth.uid())
    )
  ) then
    raise exception 'Only an administrator or the faculty member who created this subject can permanently delete it.';
  end if;

  if subj.is_archived is distinct from true then
    raise exception 'Archive the subject before permanently deleting it.';
  end if;

  if lower(trim(coalesce(p_confirm_name, ''))) <> lower(trim(subj.name)) then
    raise exception 'Confirmation name does not match "%".', subj.name;
  end if;

  select count(*) into session_count
  from public.attendance_sessions s
  where s.subject_id = subj.id;

  if session_count > 0 then
    raise exception 'Cannot permanently delete: subject has % saved attendance register(s). Keep it archived to preserve history.', session_count;
  end if;

  select coalesce(nullif(trim(fp.display_name), ''), 'Faculty')
  into actor_name
  from public.faculty_profiles fp
  where fp.id = (select auth.uid());

  delete from public.subject_enrollments se
  where se.subject_id = subj.id;

  delete from public.timetable_slots ts
  where ts.subject_id = subj.id;

  insert into public.deletion_tombstones (
    id, table_name, record_id, deleted_by, deleted_at
  )
  values (
    tombstone_id, 'subjects', subj.id, actor_name, now()
  )
  on conflict (table_name, record_id) do update
  set
    deleted_by = excluded.deleted_by,
    deleted_at = now()
  returning * into saved_tombstone;

  delete from public.subjects where id = subj.id;

  return jsonb_build_object(
    'ok', true,
    'already_deleted', false,
    'tombstone', to_jsonb(saved_tombstone)
  );
end;
$$;

revoke all on function public.delete_archived_subject_permanently(text, text) from public, anon;
grant execute on function public.delete_archived_subject_permanently(text, text) to authenticated;

commit;
