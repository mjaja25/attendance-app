-- College Attendance Register — Production Supabase Postgres Schema & Auth RLS
-- Follows Supabase RLS security & performance best practices (private schema helper + initPlan caching).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 1. Faculty Profiles (linked to Supabase Auth users)
-- New accounts default to is_active = false (Pending Approval) until an Admin approves
-- them in the built-in /admin portal or their verified email matches approved_faculty_emails.
-- First-time bootstrap (run once in Supabase SQL Editor after creating your own account):
--   update public.faculty_profiles set role = 'admin', is_active = true where lower(email) = 'you@example.com';
create table if not exists public.faculty_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  display_name text not null,
  department_name text not null default '',
  role text not null default 'faculty' check (role in ('faculty', 'hod', 'admin')),
  is_active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Ensure pre-existing deployments switch defaults for new inserts
alter table public.faculty_profiles alter column is_active set default false;
alter table public.faculty_profiles alter column department_name set default '';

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
      and fp.role = 'admin'
  );
$$;

create or replace function private.unchanged_faculty_privileges(
  target_id uuid,
  new_role text,
  new_is_active boolean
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
  );
$$;

revoke execute on function private.is_active_faculty() from public, anon;
grant execute on function private.is_active_faculty() to authenticated;

revoke execute on function private.is_admin_faculty() from public, anon;
grant execute on function private.is_admin_faculty() to authenticated;

revoke execute on function private.unchanged_faculty_privileges(uuid, text, boolean) from public, anon;
grant execute on function private.unchanged_faculty_privileges(uuid, text, boolean) to authenticated;

create or replace function private.guard_faculty_profile_privileges()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is not null and not (select private.is_admin_faculty()) then
    if new.role is distinct from old.role or new.is_active is distinct from old.is_active then
      raise exception 'Only administrators can modify faculty role or active status.';
    end if;
  end if;

  if old.role = 'admin' and old.is_active = true and (new.role <> 'admin' or new.is_active = false) then
    if not exists (
      select 1
      from public.faculty_profiles fp
      where fp.id <> old.id
        and fp.role = 'admin'
        and fp.is_active = true
    ) then
      raise exception 'Cannot deactivate or demote the last active administrator.';
    end if;
  end if;

  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists guard_faculty_profile_privileges on public.faculty_profiles;
create trigger guard_faculty_profile_privileges
  before update on public.faculty_profiles
  for each row execute function private.guard_faculty_profile_privileges();

-- 1b. Pre-Approved Faculty Email Allowlist (Admin-only management via /admin)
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

-- 1c. Globally Shared Departments List (starts empty; managed by Admins via /admin -> Depts)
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
  using ((select private.is_active_faculty()) or (select private.is_admin_faculty()));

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

-- Clean up any legacy non-department placeholder values from earlier builds
update public.faculty_profiles
set department_name = ''
where department_name in ('Wokha, Nagaland • Estd. 1974', 'Department of Computer Science');

update public.approved_faculty_emails
set department_name = ''
where department_name in ('Wokha, Nagaland • Estd. 1974', 'Department of Computer Science');

drop policy if exists "faculty_profiles_select" on public.faculty_profiles;
create policy "faculty_profiles_select"
  on public.faculty_profiles
  for select
  to authenticated
  using (
    (select auth.uid()) = id
    or (select private.is_admin_faculty())
    or (is_active = true and (select private.is_active_faculty()))
  );

drop policy if exists "faculty_profiles_insert_self" on public.faculty_profiles;
create policy "faculty_profiles_insert_self"
  on public.faculty_profiles
  for insert
  to authenticated
  with check (
    (select auth.uid()) = id
    and role = 'faculty'
    and is_active = false
  );

drop policy if exists "faculty_profiles_update_self" on public.faculty_profiles;
create policy "faculty_profiles_update_self"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select auth.uid()) = id and is_active = true)
  with check (
    (select auth.uid()) = id
    and (select private.unchanged_faculty_privileges(id, role, is_active))
  );

drop policy if exists "faculty_profiles_update_admin" on public.faculty_profiles;
create policy "faculty_profiles_update_admin"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

create or replace function private.handle_new_faculty_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(trim(coalesce(new.email, '')));
  allow_row public.approved_faculty_emails%rowtype;
  auto_activate boolean := false;
  assigned_role text := 'faculty';
  assigned_dept text := '';
begin
  -- Only auto-activate immediately when email ownership is already confirmed AND email is allowlisted
  if new.email_confirmed_at is not null and normalized_email <> '' then
    select * into allow_row
    from public.approved_faculty_emails
    where email = normalized_email;
    if found then
      auto_activate := true;
      assigned_role := allow_row.role;
      if nullif(trim(allow_row.department_name), '') is not null then
        assigned_dept := trim(allow_row.department_name);
      end if;
    end if;
  end if;

  insert into public.faculty_profiles (id, email, display_name, department_name, role, is_active)
  values (
    new.id,
    normalized_email,
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
      split_part(coalesce(normalized_email, 'Faculty'), '@', 1)
    ),
    assigned_dept,
    assigned_role,
    auto_activate
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create or replace function private.activate_verified_approved_faculty()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(trim(coalesce(new.email, '')));
  allow_row public.approved_faculty_emails%rowtype;
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null and normalized_email <> '' then
    select * into allow_row
    from public.approved_faculty_emails
    where email = normalized_email;
    if found then
      update public.faculty_profiles
      set
        is_active = true,
        role = allow_row.role,
        department_name = case
          when nullif(trim(allow_row.department_name), '') is not null
            then trim(allow_row.department_name)
          else department_name
        end,
        updated_at = now()
      where id = new.id
        and is_active = false;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_faculty on auth.users;
create trigger on_auth_user_created_faculty
  after insert on auth.users
  for each row execute function private.handle_new_faculty_user();

drop trigger if exists on_auth_user_confirmed_faculty on auth.users;
create trigger on_auth_user_confirmed_faculty
  after update of email_confirmed_at on auth.users
  for each row execute function private.activate_verified_approved_faculty();

-- Backfill any pre-existing auth users as pending unless already present
insert into public.faculty_profiles (id, email, display_name, role, is_active)
select
  u.id,
  lower(trim(coalesce(u.email, ''))),
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
    split_part(coalesce(u.email, 'Faculty'), '@', 1)
  ),
  'faculty',
  false
from auth.users u
on conflict (id) do nothing;

-- Server-authoritative timestamp trigger for clock-skew-safe incremental sync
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

-- 2. Domain Tables (mirrored in IndexedDB; sync_queue remains local-only)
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
  semester_id text not null references public.semesters(id) on delete cascade,
  name text not null,
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty'
);

create table if not exists public.subjects (
  id text primary key,
  semester_id text not null references public.semesters(id) on delete cascade,
  class_id text not null references public.classes(id) on delete cascade,
  name text not null,
  code text not null default '',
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
  class_id text not null references public.classes(id) on delete cascade,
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
  semester_id text not null references public.semesters(id) on delete cascade,
  class_id text not null references public.classes(id) on delete cascade,
  subject_id text not null references public.subjects(id) on delete cascade,
  period_id text not null references public.periods(id) on delete cascade,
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
  session_id text not null references public.attendance_sessions(id) on delete cascade,
  student_id text not null references public.students(id) on delete cascade,
  status text not null check (status in ('P', 'A', 'L')),
  note text,
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty',
  unique (session_id, student_id)
);

create table if not exists public.locked_months (
  id text primary key,
  month text not null, -- YYYY-MM
  class_id text not null,
  is_locked boolean not null default false,
  locked_by text not null default 'Faculty',
  locked_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

-- Foreign key, query & incremental delta-sync indexes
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

-- Strict Row Level Security + server_updated_at triggers/indexes across all 8 synced tables
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'semesters', 'classes', 'subjects', 'periods',
    'students', 'attendance_sessions', 'attendance_records', 'locked_months'
  ] loop
    execute format('alter table public.%I add column if not exists server_updated_at timestamptz not null default now();', tbl);
    execute format('create index if not exists idx_%I_server_updated_at on public.%I (server_updated_at);', tbl, tbl);
    execute format('drop trigger if exists set_server_updated_at on public.%I;', tbl);
    execute format(
      'create trigger set_server_updated_at before insert or update on public.%I for each row execute function private.set_server_updated_at();',
      tbl, tbl
    );
    execute format('alter table public.%I enable row level security;', tbl);
    execute format('revoke all on public.%I from public, anon;', tbl);
    execute format('grant select, insert, update, delete on public.%I to authenticated;', tbl);
    execute format(
      'drop policy if exists "faculty_rw_%I" on public.%I; create policy "faculty_rw_%I" on public.%I for all to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));',
      tbl, tbl, tbl, tbl
    );
  end loop;
end $$;

-- 3. Lightweight Keep-Alive Heartbeat RPC (prevents 7-day Supabase free-tier pausing)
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

-- 4. Idempotent Starter Master Data (Sem I–VIII, 7 Classes per Sem, Shared P1–P5 Periods)
-- Baseline updated_at = '2025-01-01T00:00:00.000Z' ensures any faculty edit wins during sync.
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
  i integer;
  j integer;
  baseline timestamptz := '2025-01-01T00:00:00.000Z';
begin
  for i in 1..array_length(sem_names, 1) loop
    insert into public.semesters (id, name, sort_order, is_archived, created_at, updated_at, updated_by)
    values ('sem-' || i, sem_names[i], i, false, baseline, baseline, 'System')
    on conflict (id) do nothing;

    for j in 1..array_length(cls_slugs, 1) loop
      insert into public.classes (id, semester_id, name, sort_order, is_archived, created_at, updated_at, updated_by)
      values ('cls-sem-' || i || '-' || cls_slugs[j], 'sem-' || i, cls_names[j], j, false, baseline, baseline, 'System')
      on conflict (id) do nothing;
    end loop;
  end loop;

  insert into public.periods (id, name, time_label, sort_order, is_archived, created_at, updated_at, updated_by)
  values
    ('per-1', 'P1', '09:00–09:50', 1, false, baseline, baseline, 'System'),
    ('per-2', 'P2', '10:00–10:50', 2, false, baseline, baseline, 'System'),
    ('per-3', 'P3', '11:00–11:50', 3, false, baseline, baseline, 'System'),
    ('per-4', 'P4', '12:00–12:50', 4, false, baseline, baseline, 'System'),
    ('per-5', 'P5', '14:00–14:50', 5, false, baseline, baseline, 'System')
  on conflict (id) do nothing;
end $$;
