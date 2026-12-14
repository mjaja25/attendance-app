-- College Attendance Register — Production Supabase Postgres Schema & Auth RLS
-- Follows Supabase RLS security & performance best practices (private schema helper + initPlan caching).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;

-- 1. Faculty Profiles (linked to Supabase Auth users)
-- New accounts ALWAYS default to is_active = false and account_status = 'pending'
-- until an active Admin (e.g. Vice Principal) approves them in the built-in /admin portal.
-- Automatic email-allowlist activation is disabled so manual approval is the single gatekeeper.
-- First-time bootstrap (run once in Supabase SQL Editor after creating your own account):
--   update public.faculty_profiles
--   set role = 'admin', is_active = true, account_status = 'approved'
--   where lower(email) = 'you@example.com';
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

-- Ensure pre-existing deployments gain phone & account_status cleanly
alter table public.faculty_profiles add column if not exists phone text not null default '';
alter table public.faculty_profiles add column if not exists account_status text not null default 'pending';
alter table public.faculty_profiles alter column is_active set default false;
alter table public.faculty_profiles alter column account_status set default 'pending';
alter table public.faculty_profiles alter column department_name set default '';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'faculty_profiles_account_status_check'
      and conrelid = 'public.faculty_profiles'::regclass
  ) then
    alter table public.faculty_profiles
      add constraint faculty_profiles_account_status_check
      check (account_status in ('pending', 'approved', 'deactivated'));
  end if;
end $$;

-- Grandfather existing active accounts as approved so active admins/faculty are never locked out
update public.faculty_profiles
set account_status = 'approved'
where is_active = true
  and account_status <> 'approved';

update public.faculty_profiles
set is_active = false
where account_status <> 'approved'
  and is_active = true;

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

create or replace function private.unchanged_faculty_privileges_v2(
  target_id uuid,
  new_role text,
  new_is_active boolean,
  new_account_status text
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
  );
$$;

revoke execute on function private.is_active_faculty() from public, anon;
grant execute on function private.is_active_faculty() to authenticated;

revoke execute on function private.is_admin_faculty() from public, anon;
grant execute on function private.is_admin_faculty() to authenticated;

revoke execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text) from public, anon;
grant execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text) to authenticated;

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
      or new.account_status is distinct from old.account_status then
      raise exception 'Only administrators can modify faculty role or approval status.';
    end if;
  end if;

  -- Keep is_active and account_status strictly in sync
  if new.account_status is distinct from old.account_status then
    new.is_active := (new.account_status = 'approved');
  elsif new.is_active is distinct from old.is_active then
    new.account_status := case when new.is_active then 'approved' else 'deactivated' end;
  end if;

  if old.role = 'admin'
    and old.is_active = true
    and old.account_status = 'approved'
    and (new.role <> 'admin' or new.is_active = false or new.account_status <> 'approved') then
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

drop trigger if exists guard_faculty_profile_privileges on public.faculty_profiles;
create trigger guard_faculty_profile_privileges
  before update on public.faculty_profiles
  for each row execute function private.guard_faculty_profile_privileges();

drop trigger if exists guard_faculty_profile_delete on public.faculty_profiles;
create trigger guard_faculty_profile_delete
  before delete on public.faculty_profiles
  for each row execute function private.guard_faculty_profile_delete();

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

-- 1c. Globally Shared Departments List (seeded with 6 college departments; managed by Admins via /admin -> Depts)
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

-- Read-only public RPC for the Sign Up department dropdown (exposes only id, name, sort_order; no PII)
create or replace function public.list_signup_departments()
returns table (
  id text,
  name text,
  sort_order integer
)
language sql
stable
security definer
set search_path = ''
as $$
  select d.id, d.name, d.sort_order
  from public.departments d
  order by d.sort_order asc, d.name asc;
$$;

revoke all on function public.list_signup_departments() from public;
grant execute on function public.list_signup_departments() to anon, authenticated;

-- Seed the 6 canonical Mount Tiyi College departments idempotently (by case-insensitive name)
insert into public.departments (id, name, sort_order, created_by)
select v.id, v.name, v.sort_order, 'System'
from (
  values
    ('dept-english', 'Department of English', 1),
    ('dept-economics', 'Department of Economics', 2),
    ('dept-history', 'Department of History', 3),
    ('dept-political-science', 'Department of Political Science', 4),
    ('dept-education', 'Department of Education', 5),
    ('dept-sociology', 'Department of Sociology', 6)
) as v(id, name, sort_order)
where not exists (
  select 1
  from public.departments existing
  where lower(trim(existing.name)) = lower(trim(v.name))
);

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
    and account_status = 'pending'
  );

drop policy if exists "faculty_profiles_update_self" on public.faculty_profiles;
create policy "faculty_profiles_update_self"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select auth.uid()) = id and is_active = true and account_status = 'approved')
  with check (
    (select auth.uid()) = id
    and (select private.unchanged_faculty_privileges_v2(id, role, is_active, account_status))
  );

drop function if exists private.unchanged_faculty_privileges(uuid, text, boolean);

drop policy if exists "faculty_profiles_update_admin" on public.faculty_profiles;
create policy "faculty_profiles_update_admin"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select private.is_admin_faculty()))
  with check ((select private.is_admin_faculty()));

-- Always create new signups as pending faculty (manual Vice Principal approval is the sole gatekeeper)
create or replace function private.handle_new_faculty_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_email text := lower(trim(coalesce(new.email, '')));
  meta_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'display_name', '')), '');
  meta_phone text := trim(coalesce(new.raw_user_meta_data ->> 'phone', ''));
  meta_dept text := trim(coalesce(new.raw_user_meta_data ->> 'department_name', ''));
begin
  insert into public.faculty_profiles (
    id,
    email,
    display_name,
    phone,
    department_name,
    role,
    is_active,
    account_status
  )
  values (
    new.id,
    normalized_email,
    coalesce(meta_name, nullif(split_part(normalized_email, '@', 1), ''), 'Faculty'),
    meta_phone,
    meta_dept,
    'faculty',
    false,
    'pending'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_faculty on auth.users;
create trigger on_auth_user_created_faculty
  after insert on auth.users
  for each row execute function private.handle_new_faculty_user();

-- Disable legacy auto-activation on email confirmation
drop trigger if exists on_auth_user_confirmed_faculty on auth.users;
drop function if exists private.activate_verified_approved_faculty();

-- Backfill any pre-existing auth users as pending unless already present
insert into public.faculty_profiles (id, email, display_name, phone, role, is_active, account_status)
select
  u.id,
  lower(trim(coalesce(u.email, ''))),
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
    nullif(split_part(coalesce(u.email, 'Faculty'), '@', 1), ''),
    'Faculty'
  ),
  trim(coalesce(u.raw_user_meta_data ->> 'phone', '')),
  'faculty',
  false,
  'pending'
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
