-- College Attendance Register — Production Supabase Postgres Schema & Auth RLS
-- Run this script in the Supabase SQL Editor before enabling multi-teacher sync.

-- 1. Faculty Profiles (linked to Supabase Auth users)
create table if not exists public.faculty_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  display_name text not null,
  department_name text not null default 'Department of Computer Science',
  role text not null default 'faculty' check (role in ('faculty', 'hod', 'admin')),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.faculty_profiles enable row level security;

create or replace function public.is_active_faculty()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.faculty_profiles fp
    where fp.id = auth.uid()
      and fp.is_active = true
  );
$$;

drop policy if exists "faculty_profiles_select" on public.faculty_profiles;
create policy "faculty_profiles_select"
  on public.faculty_profiles
  for select
  to authenticated
  using (auth.uid() = id or public.is_active_faculty());

drop policy if exists "faculty_profiles_insert_self" on public.faculty_profiles;
create policy "faculty_profiles_insert_self"
  on public.faculty_profiles
  for insert
  to authenticated
  with check (auth.uid() = id);

drop policy if exists "faculty_profiles_update_self" on public.faculty_profiles;
create policy "faculty_profiles_update_self"
  on public.faculty_profiles
  for update
  to authenticated
  using (auth.uid() = id)
  with check (auth.uid() = id);

create or replace function public.handle_new_faculty_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.faculty_profiles (id, email, display_name)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(
      nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''),
      split_part(coalesce(new.email, 'Faculty'), '@', 1)
    )
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created_faculty on auth.users;
create trigger on_auth_user_created_faculty
  after insert on auth.users
  for each row execute function public.handle_new_faculty_user();

-- Backfill any pre-existing auth users
insert into public.faculty_profiles (id, email, display_name)
select
  u.id,
  coalesce(u.email, ''),
  coalesce(
    nullif(trim(u.raw_user_meta_data ->> 'display_name'), ''),
    split_part(coalesce(u.email, 'Faculty'), '@', 1)
  )
from auth.users u
on conflict (id) do nothing;

-- 2. Domain Tables (mirrored in IndexedDB; sync_queue remains local-only)
create table if not exists public.semesters (
  id text primary key,
  name text not null,
  sort_order integer not null default 0,
  is_archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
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
  updated_at timestamptz not null default now()
);

-- Performance & incremental delta-sync indexes
create index if not exists idx_sessions_date_class on public.attendance_sessions (date, class_id);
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

-- Strict Row Level Security: only authenticated active faculty can read or write
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'semesters', 'classes', 'subjects', 'periods',
    'students', 'attendance_sessions', 'attendance_records', 'locked_months'
  ] loop
    execute format('alter table public.%I enable row level security;', tbl);
    execute format(
      'drop policy if exists "faculty_rw_%I" on public.%I; create policy "faculty_rw_%I" on public.%I for all to authenticated using (public.is_active_faculty()) with check (public.is_active_faculty());',
      tbl, tbl, tbl, tbl
    );
  end loop;
end $$;
