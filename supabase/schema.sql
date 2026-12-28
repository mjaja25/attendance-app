-- College Attendance Register — Production Supabase Postgres Schema & Auth RLS
-- Follows Supabase RLS security & performance best practices (private schema helper + initPlan caching).

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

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

revoke execute on function private.is_active_faculty() from public, anon;
grant execute on function private.is_active_faculty() to authenticated;

revoke execute on function private.is_admin_faculty() from public, anon;
grant execute on function private.is_admin_faculty() to authenticated;

revoke execute on function private.is_hod_or_admin_faculty() from public, anon;
grant execute on function private.is_hod_or_admin_faculty() to authenticated;

revoke execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text, text, text) from public, anon;
grant execute on function private.unchanged_faculty_privileges_v2(uuid, text, boolean, text, text, text) to authenticated;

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
    and (
      (select auth.jwt() ->> 'email') is null
      or lower(trim(email)) = lower(trim((select auth.jwt() ->> 'email')))
    )
  );

drop policy if exists "faculty_profiles_update_self" on public.faculty_profiles;
create policy "faculty_profiles_update_self"
  on public.faculty_profiles
  for update
  to authenticated
  using ((select auth.uid()) = id and is_active = true and account_status = 'approved')
  with check (
    (select auth.uid()) = id
    and (select private.unchanged_faculty_privileges_v2(id, role, is_active, account_status, email, display_name))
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

revoke execute on function private.handle_new_faculty_user() from public, anon, authenticated;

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

revoke execute on function private.set_server_updated_at() from public, anon, authenticated;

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

create unique index if not exists idx_semesters_active_name_unique
  on public.semesters (lower(trim(name)))
  where is_archived = false;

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

alter table public.classes add column if not exists department_name text not null default '';
alter table public.classes add column if not exists stream text not null default '';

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

create unique index if not exists idx_classes_active_name_unique
  on public.classes (semester_id, lower(trim(name)))
  where is_archived = false;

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

alter table public.subjects add column if not exists department_name text not null default '';
alter table public.subjects add column if not exists paper_type text not null default 'core';
alter table public.subjects add column if not exists enrollment_mode text not null default 'class';
alter table public.subjects add column if not exists assigned_faculty_name text not null default '';
alter table public.subjects add column if not exists assigned_faculty_user_id uuid references public.faculty_profiles(id) on delete set null;
alter table public.subjects add column if not exists created_by_user_id uuid references public.faculty_profiles(id) on delete set null;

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

create unique index if not exists idx_subjects_active_name_unique
  on public.subjects (class_id, lower(trim(name)))
  where is_archived = false;

create index if not exists idx_subjects_paper_type
  on public.subjects (paper_type, enrollment_mode);

create index if not exists idx_subjects_assigned_faculty_user
  on public.subjects (assigned_faculty_user_id)
  where assigned_faculty_user_id is not null;

create index if not exists idx_subjects_created_by_user
  on public.subjects (created_by_user_id)
  where created_by_user_id is not null;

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

revoke execute on function private.guard_subject_creator() from public, anon, authenticated;

drop trigger if exists guard_subject_creator on public.subjects;
create trigger guard_subject_creator
  before insert or update on public.subjects
  for each row execute function private.guard_subject_creator();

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

create unique index if not exists idx_periods_active_name_unique
  on public.periods (lower(trim(name)))
  where is_archived = false;

create table if not exists public.timetable_slots (
  id text primary key,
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

create table if not exists public.subject_enrollments (
  id text primary key,
  subject_id text not null references public.subjects(id) on delete cascade,
  student_id text not null references public.students(id) on delete cascade,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now(),
  updated_by text not null default 'Faculty',
  unique (subject_id, student_id)
);

-- Backfill normalized enrollments from legacy subjects.elective_student_ids (ignoring orphan IDs)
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
  month text not null check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'), -- YYYY-MM
  class_id text not null,
  is_locked boolean not null default false,
  locked_by text not null default 'Faculty',
  locked_by_user_id uuid references public.faculty_profiles(id) on delete set null,
  locked_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

alter table public.locked_months
  add column if not exists locked_by_user_id uuid references public.faculty_profiles(id) on delete set null;

create index if not exists idx_locked_months_locked_by_user
  on public.locked_months (locked_by_user_id)
  where locked_by_user_id is not null;

alter table public.locked_months
  drop constraint if exists locked_months_month_format_check,
  add constraint locked_months_month_format_check
  check (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$');

-- Ensure pre-existing deployments convert historical FKs from CASCADE to RESTRICT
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

-- Foreign key, query & incremental delta-sync indexes
create index if not exists idx_classes_semester on public.classes (semester_id);
create index if not exists idx_subjects_semester on public.subjects (semester_id);
create index if not exists idx_subjects_class on public.subjects (class_id);
create index if not exists idx_subject_enrollments_subject on public.subject_enrollments (subject_id, is_archived);
create index if not exists idx_subject_enrollments_student on public.subject_enrollments (student_id);
create index if not exists idx_timetable_slots_semester on public.timetable_slots (semester_id);
create index if not exists idx_timetable_slots_class_day on public.timetable_slots (class_id, day_of_week);
create index if not exists idx_timetable_slots_subject on public.timetable_slots (subject_id);
create index if not exists idx_timetable_slots_period on public.timetable_slots (period_id);
create index if not exists idx_timetable_slots_faculty_user on public.timetable_slots (faculty_user_id) where faculty_user_id is not null;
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
create index if not exists idx_subject_enrollments_updated on public.subject_enrollments (updated_at);
create index if not exists idx_periods_updated on public.periods (updated_at);
create index if not exists idx_timetable_slots_updated on public.timetable_slots (updated_at);
create index if not exists idx_students_updated on public.students (updated_at);
create index if not exists idx_sessions_updated on public.attendance_sessions (updated_at);
create index if not exists idx_records_updated on public.attendance_records (updated_at);
create index if not exists idx_locked_months_updated on public.locked_months (updated_at);

-- 2b. Deletion Tombstones (replicate permanent deletes cleanly to offline devices)
create table if not exists public.deletion_tombstones (
  id text primary key, -- deterministic: `${table_name}__${record_id}`
  table_name text not null check (table_name in ('students', 'subjects')),
  record_id text not null,
  deleted_by text not null default 'Admin',
  deleted_at timestamptz not null default now(),
  server_updated_at timestamptz not null default now()
);

alter table public.deletion_tombstones
  drop constraint if exists deletion_tombstones_table_name_check;
alter table public.deletion_tombstones
  add constraint deletion_tombstones_table_name_check
  check (table_name in ('students', 'subjects'));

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

-- Atomic permanent delete RPC for archived students with zero attendance records (HOD or Admin only).
-- Locks the student row FOR UPDATE so concurrent attendance inserts cannot race with deletion.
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

  -- Clean up normalized subject enrollments and legacy elective subject rosters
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

-- Atomic permanent delete RPC for archived subjects with zero attendance registers
-- (Active Admin or the subject's creator only).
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

-- Month lock ownership/unlock guard & server-side attendance month-lock triggers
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

-- Strict Row Level Security + server_updated_at triggers/indexes across all 10 synced tables
-- Direct DELETE is revoked on all 10 synced tables; permanent student/subject deletion runs exclusively via RPCs above.
-- Month locks and subject ownership/department permissions are enforced server-side via RLS and BEFORE triggers.
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'semesters', 'classes', 'subjects', 'subject_enrollments', 'periods', 'timetable_slots',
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
    execute format('revoke delete on public.%I from authenticated;', tbl);
    execute format('grant select, insert, update on public.%I to authenticated;', tbl);
    execute format('drop policy if exists "faculty_rw_%I" on public.%I;', tbl, tbl);
    if tbl = 'subjects' then
      execute format('drop policy if exists "subjects_select_active" on public.%I; create policy "subjects_select_active" on public.%I for select to authenticated using ((select private.is_active_faculty()));', tbl, tbl);
      execute format('drop policy if exists "subjects_insert_active" on public.%I; create policy "subjects_insert_active" on public.%I for insert to authenticated with check ((select private.is_active_faculty()));', tbl, tbl);
      execute format('drop policy if exists "subjects_update_active" on public.%I; create policy "subjects_update_active" on public.%I for update to authenticated using ((select private.is_admin_faculty()) or (select private.can_manage_subject(created_by_user_id, assigned_faculty_user_id, department_name)) or (select private.is_active_faculty())) with check ((select private.is_admin_faculty()) or (select private.can_manage_subject(created_by_user_id, assigned_faculty_user_id, department_name)) or (select private.is_active_faculty()));', tbl, tbl);
    elsif tbl = 'locked_months' then
      execute format('drop policy if exists "locked_months_select_active" on public.%I; create policy "locked_months_select_active" on public.%I for select to authenticated using ((select private.is_active_faculty()));', tbl, tbl);
      execute format('drop policy if exists "locked_months_insert_active" on public.%I; create policy "locked_months_insert_active" on public.%I for insert to authenticated with check ((select private.is_active_faculty()) and (class_id <> ''ALL'' or (select private.is_hod_or_admin_faculty())));', tbl, tbl);
      execute format('drop policy if exists "locked_months_update_active" on public.%I; create policy "locked_months_update_active" on public.%I for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()) and (class_id <> ''ALL'' or (select private.is_hod_or_admin_faculty())));', tbl, tbl);
    else
      execute format('drop policy if exists "%I_select_active" on public.%I; create policy "%I_select_active" on public.%I for select to authenticated using ((select private.is_active_faculty()));', tbl, tbl, tbl, tbl);
      execute format('drop policy if exists "%I_insert_active" on public.%I; create policy "%I_insert_active" on public.%I for insert to authenticated with check ((select private.is_active_faculty()));', tbl, tbl, tbl, tbl);
      execute format('drop policy if exists "%I_update_active" on public.%I; create policy "%I_update_active" on public.%I for update to authenticated using ((select private.is_active_faculty())) with check ((select private.is_active_faculty()));', tbl, tbl, tbl, tbl);
    end if;
  end loop;
end $$;

-- Read-only security-invoker audit view surfacing multi-device (date, class, period) conflicts
-- (both whole-class collisions and overlapping custom-enrollment student records)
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

  insert into public.periods (id, name, time_label, sort_order, is_archived, created_at, updated_at, updated_by)
  values
    ('per-1', 'P1', '09:00–09:50', 1, false, baseline, baseline, 'System'),
    ('per-2', 'P2', '10:00–10:50', 2, false, baseline, baseline, 'System'),
    ('per-3', 'P3', '11:00–11:50', 3, false, baseline, baseline, 'System'),
    ('per-4', 'P4', '12:00–12:50', 4, false, baseline, baseline, 'System'),
    ('per-5', 'P5', '14:00–14:50', 5, false, baseline, baseline, 'System')
  on conflict (id) do nothing;
end $$;
