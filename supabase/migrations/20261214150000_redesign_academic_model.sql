-- Migration: Normalize academic model for 8-semester Arts / NEP / CBCS college
-- 1. Adds department_name & stream metadata on classes
-- 2. Adds department_name, paper_type, enrollment_mode, assigned faculty on subjects
-- 3. Introduces normalized subject_enrollments join table (eliminates JSON LWW overwrite races & enables cross-class pools)
-- 4. Introduces weekly timetable_slots table (links Day -> Period -> Class -> Subject -> Faculty)
-- 5. Backfills existing data idempotently with zero destructive drops
-- 6. Adds unique (month, class_id) index on locked_months (guarded) and updates delete_archived_student_permanently RPC
-- 7. Adds security_invoker audit view v_active_period_conflicts

begin;

-- 1. Enhance public.classes with stream & department metadata
alter table public.classes
  add column if not exists department_name text not null default '';

alter table public.classes
  add column if not exists stream text not null default '';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'classes_stream_check'
      and conrelid = 'public.classes'::regclass
  ) then
    alter table public.classes
      add constraint classes_stream_check
      check (stream in ('', 'general', 'honours'));
  end if;
end $$;

update public.classes
set
  stream = case
    when lower(name) like '%hons%' or lower(name) like '%honours%' then 'honours'
    else 'general'
  end
where stream = '';

update public.classes
set department_name = case
  when lower(name) like '%english%' then 'Department of English'
  when lower(name) like '%economics%' then 'Department of Economics'
  when lower(name) like '%history%' then 'Department of History'
  when lower(name) like '%political science%' or lower(name) like '%pol. sci%' or lower(name) like '%pol science%' then 'Department of Political Science'
  when lower(name) like '%education%' then 'Department of Education'
  when lower(name) like '%sociology%' then 'Department of Sociology'
  else ''
end
where department_name = ''
  and (lower(name) like '%hons%' or lower(name) like '%honours%');

-- 2. Enhance public.subjects with NEP paper_type, enrollment_mode, department, and assigned faculty
alter table public.subjects
  add column if not exists department_name text not null default '';

alter table public.subjects
  add column if not exists paper_type text not null default 'core';

alter table public.subjects
  add column if not exists enrollment_mode text not null default 'class';

alter table public.subjects
  add column if not exists assigned_faculty_name text not null default '';

alter table public.subjects
  add column if not exists assigned_faculty_user_id uuid references public.faculty_profiles(id) on delete set null;

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'subjects_paper_type_check'
      and conrelid = 'public.subjects'::regclass
  ) then
    alter table public.subjects
      add constraint subjects_paper_type_check
      check (paper_type in ('core', 'minor', 'elective', 'aec', 'sec', 'vac', 'mdc'));
  end if;

  if not exists (
    select 1
    from pg_constraint
    where conname = 'subjects_enrollment_mode_check'
      and conrelid = 'public.subjects'::regclass
  ) then
    alter table public.subjects
      add constraint subjects_enrollment_mode_check
      check (enrollment_mode in ('class', 'custom'));
  end if;
end $$;

update public.subjects
set
  enrollment_mode = 'custom',
  paper_type = case when paper_type = 'core' then 'elective' else paper_type end
where is_elective = true
  and enrollment_mode <> 'custom';

create index if not exists idx_subjects_assigned_faculty_user
  on public.subjects (assigned_faculty_user_id)
  where assigned_faculty_user_id is not null;

create index if not exists idx_subjects_paper_type
  on public.subjects (paper_type, enrollment_mode);

-- 3. Normalized Subject Enrollments join table
create table if not exists public.subject_enrollments (
  id text primary key, -- deterministic: `enr__${subject_id}__${student_id}`
  subject_id text not null references public.subjects(id) on delete cascade,
  student_id text not null references public.students(id) on delete cascade,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty',
  unique (subject_id, student_id)
);

create index if not exists idx_subject_enrollments_subject
  on public.subject_enrollments (subject_id, is_archived);
create index if not exists idx_subject_enrollments_student
  on public.subject_enrollments (student_id);
create index if not exists idx_subject_enrollments_updated
  on public.subject_enrollments (updated_at);
create index if not exists idx_subject_enrollments_server_updated_at
  on public.subject_enrollments (server_updated_at);

drop trigger if exists set_server_updated_at on public.subject_enrollments;
create trigger set_server_updated_at
  before insert or update on public.subject_enrollments
  for each row execute function private.set_server_updated_at();

alter table public.subject_enrollments enable row level security;
revoke all on public.subject_enrollments from public, anon;
grant select, insert, update, delete on public.subject_enrollments to authenticated;

drop policy if exists "faculty_rw_subject_enrollments" on public.subject_enrollments;
create policy "faculty_rw_subject_enrollments"
  on public.subject_enrollments
  for all
  to authenticated
  using ((select private.is_active_faculty()))
  with check ((select private.is_active_faculty()));

-- Backfill normalized enrollments from existing subjects.elective_student_ids (ignoring orphan IDs)
insert into public.subject_enrollments (
  id, subject_id, student_id, is_archived, created_at, updated_at, updated_by
)
select
  'enr__' || s.id || '__' || elem.student_id,
  s.id,
  elem.student_id,
  false,
  s.created_at,
  s.updated_at,
  s.updated_by
from public.subjects s
cross join lateral jsonb_array_elements_text(
  case
    when jsonb_typeof(s.elective_student_ids) = 'array' then s.elective_student_ids
    else '[]'::jsonb
  end
) as elem(student_id)
inner join public.students st on st.id = elem.student_id
where s.is_elective = true
  and jsonb_typeof(s.elective_student_ids) = 'array'
on conflict (subject_id, student_id) do nothing;

-- 4. Weekly Timetable Slots table
create table if not exists public.timetable_slots (
  id text primary key, -- deterministic: `tt__d${day_of_week}__${period_id}__${class_id}__${subject_id}`
  day_of_week smallint not null check (day_of_week between 1 and 6),
  semester_id text not null references public.semesters(id) on delete cascade,
  class_id text not null references public.classes(id) on delete cascade,
  subject_id text not null references public.subjects(id) on delete cascade,
  period_id text not null references public.periods(id) on delete cascade,
  faculty_name text not null default '',
  faculty_user_id uuid references public.faculty_profiles(id) on delete set null,
  room text not null default '',
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create unique index if not exists idx_timetable_slots_active_natural_unique
  on public.timetable_slots (day_of_week, period_id, class_id, subject_id)
  where is_archived = false;

create index if not exists idx_timetable_slots_semester
  on public.timetable_slots (semester_id);
create index if not exists idx_timetable_slots_class_day
  on public.timetable_slots (class_id, day_of_week);
create index if not exists idx_timetable_slots_subject
  on public.timetable_slots (subject_id);
create index if not exists idx_timetable_slots_period
  on public.timetable_slots (period_id);
create index if not exists idx_timetable_slots_faculty_user
  on public.timetable_slots (faculty_user_id)
  where faculty_user_id is not null;
create index if not exists idx_timetable_slots_updated
  on public.timetable_slots (updated_at);
create index if not exists idx_timetable_slots_server_updated_at
  on public.timetable_slots (server_updated_at);

drop trigger if exists set_server_updated_at on public.timetable_slots;
create trigger set_server_updated_at
  before insert or update on public.timetable_slots
  for each row execute function private.set_server_updated_at();

alter table public.timetable_slots enable row level security;
revoke all on public.timetable_slots from public, anon;
grant select, insert, update, delete on public.timetable_slots to authenticated;

drop policy if exists "faculty_rw_timetable_slots" on public.timetable_slots;
create policy "faculty_rw_timetable_slots"
  on public.timetable_slots
  for all
  to authenticated
  using ((select private.is_active_faculty()))
  with check ((select private.is_active_faculty()));

-- 5. Guarded unique index on locked_months (month, class_id)
do $$
begin
  if not exists (
    select 1
    from public.locked_months
    group by month, class_id
    having count(*) > 1
  ) then
    create unique index if not exists idx_locked_months_month_class_unique
      on public.locked_months (month, class_id);
  end if;
end $$;

-- 6. Remove redundant condition in departments select policy
drop policy if exists "departments_select_active" on public.departments;
create policy "departments_select_active"
  on public.departments
  for select
  to authenticated
  using ((select private.is_active_faculty()));

-- 7. Update delete_archived_student_permanently RPC to also remove normalized subject_enrollments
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

-- 8. Security-invoker audit view surfacing multi-device (date, class, period) conflicts
--    (both whole-class collisions and overlapping custom-enrollment student records)
create or replace view public.v_active_period_conflicts
with (security_invoker = true) as
select
  a.date,
  a.class_id,
  a.period_id,
  count(*)::integer as session_count,
  array_agg(a.id order by a.updated_at desc) as session_ids,
  array_agg(s.name order by a.updated_at desc) as subject_names,
  array_agg(a.faculty_name order by a.updated_at desc) as faculty_names
from public.attendance_sessions a
join public.subjects s on s.id = a.subject_id
where a.is_archived = false
group by a.date, a.class_id, a.period_id
having count(*) > 1
   and (
     bool_or(s.enrollment_mode = 'class')
     or exists (
       select 1
       from public.attendance_sessions a1
       join public.attendance_records r1 on r1.session_id = a1.id
       join public.attendance_sessions a2
         on a2.date = a1.date
        and a2.class_id = a1.class_id
        and a2.period_id = a1.period_id
        and a2.is_archived = false
        and a2.id > a1.id
       join public.attendance_records r2
         on r2.session_id = a2.id
        and r2.student_id = r1.student_id
       where a1.is_archived = false
         and a1.date = a.date
         and a1.class_id = a.class_id
         and a1.period_id = a.period_id
     )
   );

revoke all on public.v_active_period_conflicts from public, anon;
grant select on public.v_active_period_conflicts to authenticated;

commit;
