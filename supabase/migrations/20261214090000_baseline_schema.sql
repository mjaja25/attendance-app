-- Baseline Migration: Bootstraps core schemas, auth tables, domain tables,
-- starter master data, and keepalive RPC so supabase/migrations/ can initialize
-- a fresh database cleanly while remaining 100% idempotent on existing deployments.

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- 1. Core Auth & Institutional Tables
create table if not exists public.faculty_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  display_name text not null,
  phone text not null default '',
  department_name text not null default '',
  role text not null default 'faculty' check (role in ('faculty', 'hod', 'admin')),
  is_active boolean not null default false,
  account_status text not null default 'pending' check (account_status in ('pending', 'approved', 'deactivated')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists idx_faculty_profiles_status
  on public.faculty_profiles (account_status, is_active);

alter table public.faculty_profiles enable row level security;
revoke all on public.faculty_profiles from public, anon;
grant select, insert, update on public.faculty_profiles to authenticated;

create or replace function private.is_active_faculty()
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
  );
$$;

create or replace function private.is_admin_faculty()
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
      and fp.role = 'admin'
  );
$$;

revoke execute on function private.is_active_faculty() from public, anon;
grant execute on function private.is_active_faculty() to authenticated;

revoke execute on function private.is_admin_faculty() from public, anon;
grant execute on function private.is_admin_faculty() to authenticated;

create or replace function private.set_server_updated_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.server_updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;

revoke execute on function private.set_server_updated_at() from public, anon, authenticated;

create table if not exists public.approved_faculty_emails (
  email text primary key,
  department_name text not null default '',
  role text not null default 'faculty' check (role in ('faculty', 'hod', 'admin')),
  notes text not null default '',
  added_by text not null default 'Admin',
  created_at timestamptz not null default now(),
  check (email = lower(trim(email)))
);

alter table public.approved_faculty_emails enable row level security;
revoke all on public.approved_faculty_emails from public, anon;
grant select, insert, update, delete on public.approved_faculty_emails to authenticated;

drop policy if exists "approved_emails_admin_all" on public.approved_faculty_emails;
create policy "approved_emails_admin_all"
  on public.approved_faculty_emails
  for all
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

create table if not exists public.departments (
  id text primary key,
  name text not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by text not null default 'Admin'
);

create unique index if not exists idx_departments_name_unique
  on public.departments (lower(trim(name)));

alter table public.departments enable row level security;
revoke all on public.departments from public, anon;
grant select, insert, update, delete on public.departments to authenticated;

drop policy if exists "departments_select_active" on public.departments;
create policy "departments_select_active"
  on public.departments
  for select
  to authenticated
  using ((select private.is_active_faculty()));

drop policy if exists "departments_admin_insert" on public.departments;
create policy "departments_admin_insert"
  on public.departments
  for insert
  to authenticated
  with check ((select private.is_admin_faculty()));

drop policy if exists "departments_admin_update" on public.departments;
create policy "departments_admin_update"
  on public.departments
  for update
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

drop policy if exists "departments_admin_delete" on public.departments;
create policy "departments_admin_delete"
  on public.departments
  for delete
  to authenticated
  using ((select private.is_admin_faculty()));

drop policy if exists "faculty_profiles_update_admin" on public.faculty_profiles;
create policy "faculty_profiles_update_admin"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

-- 2. Baseline Domain Tables
create table if not exists public.semesters (
  id text primary key,
  name text not null,
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create table if not exists public.classes (
  id text primary key,
  semester_id text not null references public.semesters(id) on delete restrict,
  name text not null,
  department_name text not null default '',
  stream text not null default '' check (stream in ('', 'general', 'honours')),
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create table if not exists public.subjects (
  id text primary key,
  semester_id text not null references public.semesters(id) on delete restrict,
  class_id text not null references public.classes(id) on delete restrict,
  name text not null,
  code text not null default '',
  department_name text not null default '',
  paper_type text not null default 'core' check (paper_type in ('core', 'minor', 'elective', 'aec', 'sec', 'vac', 'mdc')),
  enrollment_mode text not null default 'class' check (enrollment_mode in ('class', 'custom')),
  assigned_faculty_name text not null default '',
  assigned_faculty_user_id uuid references public.faculty_profiles(id) on delete set null,
  created_by_user_id uuid references public.faculty_profiles(id) on delete set null,
  is_elective boolean not null default false,
  elective_student_ids jsonb not null default '[]'::jsonb,
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create table if not exists public.periods (
  id text primary key,
  name text not null,
  time_label text not null default '',
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create table if not exists public.students (
  id text primary key,
  class_id text not null references public.classes(id) on delete restrict,
  roll_no text not null,
  name text not null,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create unique index if not exists idx_students_active_roll_unique
  on public.students (class_id, upper(trim(roll_no)))
  where is_archived = false;

create table if not exists public.attendance_sessions (
  id text primary key,
  date date not null,
  semester_id text not null references public.semesters(id) on delete restrict,
  class_id text not null references public.classes(id) on delete restrict,
  subject_id text not null references public.subjects(id) on delete restrict,
  period_id text not null references public.periods(id) on delete restrict,
  faculty_name text not null default 'Faculty',
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create unique index if not exists idx_sessions_natural_key_unique
  on public.attendance_sessions (date, class_id, subject_id, period_id)
  where is_archived = false;

create table if not exists public.attendance_records (
  id text primary key,
  session_id text not null references public.attendance_sessions(id) on delete restrict,
  student_id text not null references public.students(id) on delete restrict,
  status text not null check (status in ('P', 'A', 'L')),
  note text,
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty',
  unique (session_id, student_id)
);

create table if not exists public.locked_months (
  id text primary key,
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  class_id text not null,
  is_locked boolean not null default false,
  locked_by text not null default 'Faculty',
  locked_by_user_id uuid references public.faculty_profiles(id) on delete set null,
  locked_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

create index if not exists idx_classes_semester on public.classes (semester_id);
create index if not exists idx_subjects_semester on public.subjects (semester_id);
create index if not exists idx_subjects_class on public.subjects (class_id);
create index if not exists idx_sessions_date_class on public.attendance_sessions (date, class_id);
create index if not exists idx_sessions_class on public.attendance_sessions (class_id);
create index if not exists idx_sessions_semester on public.attendance_sessions (semester_id);
create index if not exists idx_sessions_subject on public.attendance_sessions (subject_id);
create index if not exists idx_sessions_period on public.attendance_sessions (period_id);
create index if not exists idx_records_session on public.attendance_records (session_id);
create index if not exists idx_records_student on public.attendance_records (student_id);
create index if not exists idx_students_class on public.students (class_id);

create index if not exists idx_semesters_updated on public.semesters (updated_at);
create index if not exists idx_classes_updated on public.classes (updated_at);
create index if not exists idx_subjects_updated on public.subjects (updated_at);
create index if not exists idx_periods_updated on public.periods (updated_at);
create index if not exists idx_students_updated on public.students (updated_at);
create index if not exists idx_sessions_updated on public.attendance_sessions (updated_at);
create index if not exists idx_records_updated on public.attendance_records (updated_at);
create index if not exists idx_locked_months_updated on public.locked_months (updated_at);

do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'semesters', 'classes', 'subjects', 'periods',
    'students', 'attendance_sessions', 'attendance_records', 'locked_months'
  ] loop
    execute format('create index if not exists idx_%I_server_updated_at on public.%I (server_updated_at);', tbl, tbl);
    execute format('drop trigger if exists set_server_updated_at on public.%I;', tbl);
    execute format(
      'create trigger set_server_updated_at before insert or update on public.%I for each row execute function private.set_server_updated_at();',
      tbl, tbl
    );
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on public.%I from public, anon;', tbl);
    execute format('revoke delete on public.%I from authenticated;', tbl);
    execute format('grant select, insert, update on public.%I to authenticated;', tbl);
  end loop;
end $$;

-- 3. Keepalive RPC
create or replace function public.keepalive()
returns jsonb
language sql
volatile
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true,
    'ts', clock_timestamp()
  );
$$;

revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated;

-- 4. Starter Master Data (only when semesters table is empty on fresh deployments)
do $$
declare
  sem_names text[] := array[
    'Sem I', 'Sem II', 'Sem III', 'Sem IV',
    'Sem V', 'Sem VI', 'Sem VII', 'Sem VIII'
  ];
  cls_slugs text[] := array[
    'ba-general', 'english-hons', 'economics-hons',
    'history-hons', 'political-science-hons', 'education-hons', 'sociology-hons'
  ];
  cls_names text[] := array[
    'B.A General', 'English (Hons)', 'Economics (Hons)',
    'History (Hons)', 'Political Science (Hons)', 'Education (Hons)', 'Sociology (Hons)'
  ];
  cls_depts text[] := array[
    '', 'Department of English', 'Department of Economics',
    'Department of History', 'Department of Political Science', 'Department of Education', 'Department of Sociology'
  ];
  cls_streams text[] := array[
    'general', 'honours', 'honours',
    'honours', 'honours', 'honours', 'honours'
  ];
  i integer;
  j integer;
  baseline timestamptz := '2025-01-01T00:00:00.000Z';
begin
  if not exists (select 1 from public.semesters limit 1) then
    for i in 1..array_length(sem_names, 1) loop
      insert into public.semesters (id, name, sort_order, is_archived, created_at, updated_at, updated_by)
      values ('sem-' || i, sem_names[i], i, false, baseline, baseline, 'System')
      on conflict (id) do nothing;

      for j in 1..array_length(cls_slugs, 1) loop
        insert into public.classes (
          id, semester_id, name, department_name, stream, sort_order, is_archived, created_at, updated_at, updated_by
        )
        values (
          'cls-sem-' || i || '-' || cls_slugs[j],
          'sem-' || i,
          cls_names[j],
          cls_depts[j],
          cls_streams[j],
          j,
          false,
          baseline,
          baseline,
          'System'
        )
        on conflict (id) do nothing;
      end loop;
    end loop;
  end if;

  if not exists (select 1 from public.periods limit 1) then
    insert into public.periods (id, name, time_label, sort_order, is_archived, created_at, updated_at, updated_by)
    values
      ('per-1', 'P1', '09:00–09:50', 1, false, baseline, baseline, 'System'),
      ('per-2', 'P2', '10:00–10:50', 2, false, baseline, baseline, 'System'),
      ('per-3', 'P3', '11:00–11:50', 3, false, baseline, baseline, 'System'),
      ('per-4', 'P4', '12:00–12:50', 4, false, baseline, baseline, 'System'),
      ('per-5', 'P5', '14:00–14:50', 5, false, baseline, baseline, 'System')
    on conflict (id) do nothing;
  end if;
end $$;

commit;
