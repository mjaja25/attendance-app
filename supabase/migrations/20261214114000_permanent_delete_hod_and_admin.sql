-- Migration: Allow both active HOD and Admin accounts to permanently delete archived students
-- with zero attendance records (still requires archive state, exact name match, and tombstone).

begin;

create or replace function private.is_hod_or_admin_faculty()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.faculty_profiles fp
    where fp.id = (select auth.uid())
      and fp.is_active = true
      and fp.account_status = 'approved'
      and fp.role in ('hod', 'admin')
  );
$$;

revoke execute on function private.is_hod_or_admin_faculty() from public, anon;
grant execute on function private.is_hod_or_admin_faculty() to authenticated;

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
  actor_name text := 'Admin';
  tombstone_id text := 'students__' || trim(coalesce(p_student_id, ''));
  saved_tombstone public.deletion_tombstones%rowtype;
begin
  if not (select private.is_hod_or_admin_faculty()) then
    raise exception 'Only active HODs or administrators can permanently delete archived students.';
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
  into actor_name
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
    updated_by = actor_name
  where s.elective_student_ids ? stu.id;

  insert into public.deletion_tombstones (
    id, table_name, record_id, deleted_by, deleted_at
  )
  values (
    tombstone_id, 'students', stu.id, actor_name, now()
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
