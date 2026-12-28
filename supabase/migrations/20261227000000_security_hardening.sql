-- Migration: Comprehensive Security Hardening
-- C1: Revoke direct hard DELETE on synced domain tables & enforce ON DELETE RESTRICT on historical FKs
-- H2: Grant USAGE on schema private to authenticated & revoke EXECUTE on trigger functions
-- H5: Serialize last-active-admin update/delete checks via pg_advisory_xact_lock
-- M7: Prevent non-admin self-spoofing of faculty_profiles.email and display_name
-- M20: Enforce YYYY-MM CHECK constraint on locked_months.month
-- H1: Enforce server-side month locks, lock ownership/unlock rules, and HOD/role/department isolation

begin;

-- 1. H2: Grant schema USAGE for RLS helpers and revoke direct EXECUTE on trigger functions
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- 2. M7 & H5: Lock email/display_name on non-admin self-updates + advisory lock on admin guards
drop policy if exists "faculty_profiles_update_self" on public.faculty_profiles;
drop function if exists private.unchanged_faculty_privileges_v2(uuid, text, boolean, text);

create or replace function private.unchanged_faculty_privileges_v2(
  target_id uuid,
  new_role text,
  new_is_active boolean,
  new_account_status text,
  new_email text,
  new_display_name text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.faculty_profiles fp
    where fp.id = target_id
      and fp.id = (select auth.uid())
      and fp.role = new_role
      and fp.is_active = new_is_active
      and fp.account_status = new_account_status
      and fp.email = new_email
      and fp.display_name = new_display_name
  );
$$;

revoke execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text, text, text) from public, anon;
grant execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text, text, text) to authenticated;

drop policy if exists "faculty_profiles_insert_self" on public.faculty_profiles;
create policy "faculty_profiles_insert_self"
  on public.faculty_profiles
  for insert
  to authenticated
  with check (
    (select auth.uid()) = id
    and role = 'faculty'
    and is_active = false
    and account_status = 'pending'
    and (
      (select auth.jwt() ->> 'email') is null
      or lower(trim(email)) = lower(trim((select auth.jwt() ->> 'email')))
    )
  );

create policy "faculty_profiles_update_self"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select auth.uid()) = id and is_active = true and account_status = 'approved')
  with check (
    (select auth.uid()) = id
    and (select private.unchanged_faculty_privileges_v2(id, role, is_active, account_status, email, display_name))
  );

drop policy if exists "faculty_profiles_update_admin" on public.faculty_profiles;
create policy "faculty_profiles_update_admin"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

create or replace function private.guard_faculty_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and not (select private.is_admin_faculty()) then
    if new.role is distinct from old.role
      or new.is_active is distinct from old.is_active
      or new.account_status is distinct from old.account_status
      or new.email is distinct from old.email
      or new.display_name is distinct from old.display_name then
      raise exception 'Only administrators can modify faculty role, approval status, email, or display name.';
    end if;
  end if;

  if new.account_status is distinct from old.account_status then
    new.is_active := (new.account_status = 'approved');
  elsif new.is_active is distinct from old.is_active then
    new.account_status := case when new.is_active then 'approved' else 'deactivated' end;
  end if;

  if old.role = 'admin'
    and old.is_active = true
    and old.account_status = 'approved'
    and (new.role <> 'admin' or new.is_active = false or new.account_status <> 'approved') then
    perform pg_catalog.pg_advisory_xact_lock(74219081);
    if not exists (
      select 1
      from public.faculty_profiles fp
      where fp.id <> old.id
        and fp.role = 'admin'
        and fp.is_active = true
        and fp.account_status = 'approved'
    ) then
      raise exception 'Cannot deactivate or demote the last active administrator.';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

create or replace function private.guard_faculty_profile_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role = 'admin' and old.is_active = true and old.account_status = 'approved' then
    perform pg_catalog.pg_advisory_xact_lock(74219081);
    if not exists (
      select 1
      from public.faculty_profiles fp
      where fp.id <> old.id
        and fp.role = 'admin'
        and fp.is_active = true
        and fp.account_status = 'approved'
    ) then
      raise exception 'Cannot delete the last active administrator.';
    end if;
  end if;
  return old;
end;
$$;

revoke execute on function private.guard_faculty_profile_privileges() from public, anon, authenticated;
revoke execute on function private.guard_faculty_profile_delete() from public, anon, authenticated;
revoke execute on function private.handle_new_faculty_user() from public, anon, authenticated;
revoke execute on function private.set_server_updated_at() from public, anon, authenticated;
revoke execute on function private.guard_subject_creator() from public, anon, authenticated;

-- 3. C1: Switch all historical foreign keys to ON DELETE RESTRICT
do $$
declare
  rec record;
begin
  for rec in
    select c.conname, c.conrelid::regclass as tbl
    from pg_constraint c
    join pg_attribute a
      on a.attrelid = c.conrelid
     and a.attnum = c.conkey[1]
    where c.contype = 'f'
      and array_length(c.conkey, 1) = 1
      and (
        (c.conrelid = 'public.classes'::regclass and a.attname = 'semester_id' and c.conname <> 'classes_semester_id_fkey')
        or (c.conrelid = 'public.subjects'::regclass and a.attname in ('semester_id', 'class_id') and c.conname not in ('subjects_semester_id_fkey', 'subjects_class_id_fkey'))
        or (c.conrelid = 'public.students'::regclass and a.attname = 'class_id' and c.conname <> 'students_class_id_fkey')
        or (c.conrelid = 'public.attendance_sessions'::regclass and a.attname in ('semester_id', 'class_id', 'subject_id', 'period_id') and c.conname not in ('attendance_sessions_semester_id_fkey', 'attendance_sessions_class_id_fkey', 'attendance_sessions_subject_id_fkey', 'attendance_sessions_period_id_fkey'))
        or (c.conrelid = 'public.attendance_records'::regclass and a.attname in ('session_id', 'student_id') and c.conname not in ('attendance_records_session_id_fkey', 'attendance_records_student_id_fkey'))
      )
  loop
    execute format('alter table %s drop constraint if exists %I;', rec.tbl, rec.conname);
  end loop;
end $$;

alter table public.classes
  drop constraint if exists classes_semester_id_fkey,
  add constraint classes_semester_id_fkey
  foreign key (semester_id) references public.semesters(id) on delete restrict;

alter table public.subjects
  drop constraint if exists subjects_semester_id_fkey,
  add constraint subjects_semester_id_fkey
  foreign key (semester_id) references public.semesters(id) on delete restrict;

alter table public.subjects
  drop constraint if exists subjects_class_id_fkey,
  add constraint subjects_class_id_fkey
  foreign key (class_id) references public.classes(id) on delete restrict;

alter table public.students
  drop constraint if exists students_class_id_fkey,
  add constraint students_class_id_fkey
  foreign key (class_id) references public.classes(id) on delete restrict;

alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_semester_id_fkey,
  add constraint attendance_sessions_semester_id_fkey
  foreign key (semester_id) references public.semesters(id) on delete restrict;

alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_class_id_fkey,
  add constraint attendance_sessions_class_id_fkey
  foreign key (class_id) references public.classes(id) on delete restrict;

alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_subject_id_fkey,
  add constraint attendance_sessions_subject_id_fkey
  foreign key (subject_id) references public.subjects(id) on delete restrict;

alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_period_id_fkey,
  add constraint attendance_sessions_period_id_fkey
  foreign key (period_id) references public.periods(id) on delete restrict;

alter table public.attendance_records
  drop constraint if exists attendance_records_session_id_fkey,
  add constraint attendance_records_session_id_fkey
  foreign key (session_id) references public.attendance_sessions(id) on delete restrict;

alter table public.attendance_records
  drop constraint if exists attendance_records_student_id_fkey,
  add constraint attendance_records_student_id_fkey
  foreign key (student_id) references public.students(id) on delete restrict;

-- 4. H1: Role & department isolation helpers
create or replace function private.can_manage_department(target_department text)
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
      and (
        fp.role = 'admin'
        or (
          fp.role = 'hod'
          and (
            coalesce(trim(target_department), '') = ''
            or lower(trim(fp.department_name)) = lower(trim(target_department))
          )
        )
      )
  );
$$;

create or replace function private.can_manage_subject(
  p_created_by uuid,
  p_assigned_to uuid,
  p_department_name text
)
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
      and (
        fp.role = 'admin'
        or p_created_by = fp.id
        or p_assigned_to = fp.id
        or (
          fp.role = 'hod'
          and (
            coalesce(trim(p_department_name), '') = ''
            or lower(trim(fp.department_name)) = lower(trim(p_department_name))
          )
        )
        or (
          p_created_by is null
          and p_assigned_to is null
          and (
            coalesce(trim(p_department_name), '') = ''
            or lower(trim(fp.department_name)) = lower(trim(p_department_name))
          )
        )
      )
  );
$$;

revoke execute on function private.can_manage_department(text) from public, anon;
grant execute on function private.can_manage_department(text) to authenticated;

revoke execute on function private.can_manage_subject(uuid, uuid, text) from public, anon;
grant execute on function private.can_manage_subject(uuid, uuid, text) to authenticated;

-- Update permanent student delete RPC to enforce HOD department scoping (Admin remains college-wide)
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
  stu_class_dept text := '';
  actor_role text := '';
  actor_dept text := '';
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

  select
    fp.role,
    coalesce(fp.department_name, ''),
    coalesce(nullif(trim(fp.display_name), ''), 'Admin')
  into actor_role, actor_dept, actor_name
  from public.faculty_profiles fp
  where fp.id = (select auth.uid());

  select coalesce(c.department_name, '')
  into stu_class_dept
  from public.classes c
  where c.id = stu.class_id;

  if actor_role <> 'admin'
    and coalesce(trim(stu_class_dept), '') <> ''
    and (
      coalesce(trim(actor_dept), '') = ''
      or lower(trim(stu_class_dept)) <> lower(trim(actor_dept))
    ) then
    raise exception 'HODs can only permanently delete archived students belonging to their own department (%) or general classes.', coalesce(nullif(trim(actor_dept), ''), 'unassigned');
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

  delete from public.subject_enrollments se
  where se.student_id = stu.id;

  update public.subjects s
  set
    elective_student_ids = coalesce((
      select jsonb_agg(elem)
      from jsonb_array_elements_text(s.elective_student_ids) as elem
      where elem <> stu.id
    ), '[]'::jsonb),
    updated_at = now(),
    updated_by = actor_name
  where jsonb_typeof(s.elective_student_ids) = 'array'
    and s.elective_student_ids ? stu.id;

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

-- Guard subject edits against unauthorized rename/archive/reassignment
create or replace function private.guard_subject_mutations()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if (select private.can_manage_subject(old.created_by_user_id, old.assigned_faculty_user_id, old.department_name)) then
    return new;
  end if;

  -- Allow non-owner mirror cleanup ONLY when removing deleted/moved student IDs without altering metadata
  if new.semester_id is not distinct from old.semester_id
    and new.class_id is not distinct from old.class_id
    and new.name is not distinct from old.name
    and new.code is not distinct from old.code
    and new.department_name is not distinct from old.department_name
    and new.paper_type is not distinct from old.paper_type
    and new.enrollment_mode is not distinct from old.enrollment_mode
    and new.assigned_faculty_name is not distinct from old.assigned_faculty_name
    and new.assigned_faculty_user_id is not distinct from old.assigned_faculty_user_id
    and new.created_by_user_id is not distinct from old.created_by_user_id
    and new.is_elective is not distinct from old.is_elective
    and new.sort_order is not distinct from old.sort_order
    and new.is_archived is not distinct from old.is_archived
    and jsonb_typeof(coalesce(new.elective_student_ids, '[]'::jsonb)) = 'array'
    and jsonb_array_length(coalesce(new.elective_student_ids, '[]'::jsonb))
      <= jsonb_array_length(coalesce(old.elective_student_ids, '[]'::jsonb)) then
    return new;
  end if;

  raise exception 'Only an administrator, department HOD, or the subject creator/assigned faculty can modify this subject.';
end;
$$;

revoke execute on function private.guard_subject_mutations() from public, anon, authenticated;

drop trigger if exists guard_subject_mutations on public.subjects;
create trigger guard_subject_mutations
  before update on public.subjects
  for each row execute function private.guard_subject_mutations();

-- 5. M20 & H1: locked_months YYYY-MM check, locker UUID ownership, and unlock guard
alter table public.locked_months
  add column if not exists locked_by_user_id uuid references public.faculty_profiles(id) on delete set null;

create index if not exists idx_locked_months_locked_by_user
  on public.locked_months (locked_by_user_id)
  where locked_by_user_id is not null;

alter table public.locked_months
  drop constraint if exists locked_months_month_format_check,
  add constraint locked_months_month_format_check
  check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

create or replace function private.guard_locked_months_mutation()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if not (select private.is_active_faculty()) then
    raise exception 'Only active faculty members can manage month locks.';
  end if;

  if new.class_id = 'ALL' and not (select private.is_hod_or_admin_faculty()) then
    raise exception 'Only active HODs or administrators can manage college-wide month locks.';
  end if;

  if tg_op = 'INSERT' then
    new.locked_by_user_id := (select auth.uid());
    return new;
  end if;

  if new.month is distinct from old.month or new.class_id is distinct from old.class_id then
    raise exception 'Cannot change month or class on an existing locked_months record.';
  end if;

  if old.is_locked = true and new.is_locked = false then
    if not (
      (select private.is_hod_or_admin_faculty())
      or (old.locked_by_user_id is not null and old.locked_by_user_id = (select auth.uid()))
    ) then
      raise exception 'Only the user who locked this month, an HOD, or an administrator can unlock it.';
    end if;
    new.locked_by_user_id := (select auth.uid());
  elsif old.is_locked = true and new.is_locked = true then
    if not (select private.is_hod_or_admin_faculty())
      and (old.locked_by_user_id is null or old.locked_by_user_id <> (select auth.uid())) then
      raise exception 'Month % is already locked by another user.', old.month;
    end if;
    new.locked_by_user_id := old.locked_by_user_id;
  elsif old.is_locked = false and new.is_locked = true then
    new.locked_by_user_id := (select auth.uid());
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_locked_months_mutation() from public, anon, authenticated;

drop trigger if exists guard_locked_months_mutation on public.locked_months;
create trigger guard_locked_months_mutation
  before insert or update on public.locked_months
  for each row execute function private.guard_locked_months_mutation();

-- 6. H1: Server-side month-lock enforcement on attendance_sessions & attendance_records
create or replace function private.guard_attendance_month_lock()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_month text;
  old_month text;
  sess_date date;
  sess_class_id text;
  stu_class_id text;
  old_sess_date date;
  old_sess_class_id text;
  old_stu_class_id text;
begin
  if (select auth.uid()) is null then
    return new;
  end if;

  if tg_table_name = 'attendance_sessions' then
    target_month := to_char(new.date, 'YYYY-MM');
    if exists (
      select 1
      from public.locked_months lm
      where lm.is_locked = true
        and lm.month = target_month
        and lm.class_id in ('ALL', new.class_id)
    ) then
      raise exception 'Month % is locked. Unlock the month before modifying attendance sessions.', target_month;
    end if;

    if tg_op = 'UPDATE' then
      old_month := to_char(old.date, 'YYYY-MM');
      if exists (
        select 1
        from public.locked_months lm
        where lm.is_locked = true
          and lm.month = old_month
          and lm.class_id in ('ALL', old.class_id)
      ) then
        raise exception 'Month % is locked. Unlock the month before modifying attendance sessions.', old_month;
      end if;

      if exists (
        select 1
        from public.attendance_records ar
        join public.students st on st.id = ar.student_id
        join public.locked_months lm
          on lm.is_locked = true
         and lm.month in (old_month, target_month)
         and lm.class_id in ('ALL', st.class_id)
        where ar.session_id = old.id
      ) then
        raise exception 'A student home class in this session is locked for month %.', old_month;
      end if;
    end if;
    return new;
  end if;

  if tg_table_name = 'attendance_records' then
    select s.date, s.class_id
    into sess_date, sess_class_id
    from public.attendance_sessions s
    where s.id = new.session_id;

    if sess_date is not null then
      target_month := to_char(sess_date, 'YYYY-MM');
      select st.class_id into stu_class_id
      from public.students st
      where st.id = new.student_id;

      if exists (
        select 1
        from public.locked_months lm
        where lm.is_locked = true
          and lm.month = target_month
          and lm.class_id in ('ALL', sess_class_id, coalesce(stu_class_id, sess_class_id))
      ) then
        raise exception 'Month % is locked. Unlock the month before modifying attendance records.', target_month;
      end if;
    end if;

    if tg_op = 'UPDATE' and (old.session_id is distinct from new.session_id or old.student_id is distinct from new.student_id) then
      select s.date, s.class_id
      into old_sess_date, old_sess_class_id
      from public.attendance_sessions s
      where s.id = old.session_id;

      if old_sess_date is not null then
        old_month := to_char(old_sess_date, 'YYYY-MM');
        select st.class_id into old_stu_class_id
        from public.students st
        where st.id = old.student_id;

        if exists (
          select 1
          from public.locked_months lm
          where lm.is_locked = true
            and lm.month = old_month
            and lm.class_id in ('ALL', old_sess_class_id, coalesce(old_stu_class_id, old_sess_class_id))
        ) then
          raise exception 'Month % is locked. Unlock the month before modifying attendance records.', old_month;
        end if;
      end if;
    end if;
    return new;
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_attendance_month_lock() from public, anon, authenticated;

drop trigger if exists guard_attendance_month_lock on public.attendance_sessions;
create trigger guard_attendance_month_lock
  before insert or update on public.attendance_sessions
  for each row execute function private.guard_attendance_month_lock();

drop trigger if exists guard_attendance_month_lock on public.attendance_records;
create trigger guard_attendance_month_lock
  before insert or update on public.attendance_records
  for each row execute function private.guard_attendance_month_lock();

-- 7. C1 & H1: Revoke direct DELETE and replace FOR ALL policies across all 10 synced tables
revoke delete on public.semesters from public, anon, authenticated;
grant select, insert, update on public.semesters to authenticated;
drop policy if exists "faculty_rw_semesters" on public.semesters;
drop policy if exists "semesters_select_active" on public.semesters;
create policy "semesters_select_active" on public.semesters for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "semesters_insert_active" on public.semesters;
create policy "semesters_insert_active" on public.semesters for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "semesters_update_active" on public.semesters;
create policy "semesters_update_active" on public.semesters for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.classes from public, anon, authenticated;
grant select, insert, update on public.classes to authenticated;
drop policy if exists "faculty_rw_classes" on public.classes;
drop policy if exists "classes_select_active" on public.classes;
create policy "classes_select_active" on public.classes for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "classes_insert_active" on public.classes;
create policy "classes_insert_active" on public.classes for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "classes_update_active" on public.classes;
create policy "classes_update_active" on public.classes for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.subjects from public, anon, authenticated;
grant select, insert, update on public.subjects to authenticated;
drop policy if exists "faculty_rw_subjects" on public.subjects;
drop policy if exists "subjects_select_active" on public.subjects;
create policy "subjects_select_active" on public.subjects for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "subjects_insert_active" on public.subjects;
create policy "subjects_insert_active" on public.subjects for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "subjects_update_active" on public.subjects;
create policy "subjects_update_active"
  on public.subjects
  for update
  to authenticated
  using (
    (select private.is_admin_faculty())
    or (select private.can_manage_subject(created_by_user_id, assigned_faculty_user_id, department_name))
    or (select private.is_active_faculty())
  )
  with check (
    (select private.is_admin_faculty())
    or (select private.can_manage_subject(created_by_user_id, assigned_faculty_user_id, department_name))
    or (select private.is_active_faculty())
  );

revoke delete on public.subject_enrollments from public, anon, authenticated;
grant select, insert, update on public.subject_enrollments to authenticated;
drop policy if exists "faculty_rw_subject_enrollments" on public.subject_enrollments;
drop policy if exists "subject_enrollments_select_active" on public.subject_enrollments;
create policy "subject_enrollments_select_active" on public.subject_enrollments for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "subject_enrollments_insert_active" on public.subject_enrollments;
create policy "subject_enrollments_insert_active" on public.subject_enrollments for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "subject_enrollments_update_active" on public.subject_enrollments;
create policy "subject_enrollments_update_active" on public.subject_enrollments for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.periods from public, anon, authenticated;
grant select, insert, update on public.periods to authenticated;
drop policy if exists "faculty_rw_periods" on public.periods;
drop policy if exists "periods_select_active" on public.periods;
create policy "periods_select_active" on public.periods for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "periods_insert_active" on public.periods;
create policy "periods_insert_active" on public.periods for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "periods_update_active" on public.periods;
create policy "periods_update_active" on public.periods for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.timetable_slots from public, anon, authenticated;
grant select, insert, update on public.timetable_slots to authenticated;
drop policy if exists "faculty_rw_timetable_slots" on public.timetable_slots;
drop policy if exists "timetable_slots_select_active" on public.timetable_slots;
create policy "timetable_slots_select_active" on public.timetable_slots for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "timetable_slots_insert_active" on public.timetable_slots;
create policy "timetable_slots_insert_active" on public.timetable_slots for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "timetable_slots_update_active" on public.timetable_slots;
create policy "timetable_slots_update_active" on public.timetable_slots for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.students from public, anon, authenticated;
grant select, insert, update on public.students to authenticated;
drop policy if exists "faculty_rw_students" on public.students;
drop policy if exists "students_select_active" on public.students;
create policy "students_select_active" on public.students for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "students_insert_active" on public.students;
create policy "students_insert_active" on public.students for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "students_update_active" on public.students;
create policy "students_update_active" on public.students for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.attendance_sessions from public, anon, authenticated;
grant select, insert, update on public.attendance_sessions to authenticated;
drop policy if exists "faculty_rw_attendance_sessions" on public.attendance_sessions;
drop policy if exists "attendance_sessions_select_active" on public.attendance_sessions;
create policy "attendance_sessions_select_active" on public.attendance_sessions for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "attendance_sessions_insert_active" on public.attendance_sessions;
create policy "attendance_sessions_insert_active" on public.attendance_sessions for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "attendance_sessions_update_active" on public.attendance_sessions;
create policy "attendance_sessions_update_active" on public.attendance_sessions for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.attendance_records from public, anon, authenticated;
grant select, insert, update on public.attendance_records to authenticated;
drop policy if exists "faculty_rw_attendance_records" on public.attendance_records;
drop policy if exists "attendance_records_select_active" on public.attendance_records;
create policy "attendance_records_select_active" on public.attendance_records for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "attendance_records_insert_active" on public.attendance_records;
create policy "attendance_records_insert_active" on public.attendance_records for insert to authenticated with check ((select private.is_active_faculty()));
drop policy if exists "attendance_records_update_active" on public.attendance_records;
create policy "attendance_records_update_active" on public.attendance_records for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));

revoke delete on public.locked_months from public, anon, authenticated;
grant select, insert, update on public.locked_months to authenticated;
drop policy if exists "faculty_rw_locked_months" on public.locked_months;
drop policy if exists "locked_months_select_active" on public.locked_months;
create policy "locked_months_select_active" on public.locked_months for select to authenticated using ((select private.is_active_faculty()));
drop policy if exists "locked_months_insert_active" on public.locked_months;
create policy "locked_months_insert_active"
  on public.locked_months
  for insert
  to authenticated
  with check (
    (select private.is_active_faculty())
    and (class_id <> 'ALL' or (select private.is_hod_or_admin_faculty()))
  );
drop policy if exists "locked_months_update_active" on public.locked_months;
create policy "locked_months_update_active"
  on public.locked_months
  for update
  to authenticated
  using ((select private.is_active_faculty()))
  with check (
    (select private.is_active_faculty())
    and (class_id <> 'ALL' or (select private.is_hod_or_admin_faculty()))
  );

commit;
