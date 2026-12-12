-- College Attendance Register — Optional Supabase Postgres Schema
-- Syncs all 8 domain tables mirrored in IndexedDB (sync_queue remains local-only).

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

-- Helpful indexes for fast filtering
create index if not exists idx_sessions_date_class on public.attendance_sessions (date, class_id);
create index if not exists idx_records_session on public.attendance_records (session_id);
create index if not exists idx_records_student on public.attendance_records (student_id);
create index if not exists idx_students_class on public.students (class_id);

-- Row Level Security (enable & adapt policies for authenticated faculty in production)
alter table public.semesters enable row level security;
alter table public.classes enable row level security;
alter table public.subjects enable row level security;
alter table public.periods enable row level security;
alter table public.students enable row level security;
alter table public.attendance_sessions enable row level security;
alter table public.attendance_records enable row level security;
alter table public.locked_months enable row level security;

-- Example open faculty policy (replace `true` with `auth.role() = 'authenticated'` when auth is enabled)
do $$
declare
  tbl text;
begin
  foreach tbl in array array[
    'semesters', 'classes', 'subjects', 'periods',
    'students', 'attendance_sessions', 'attendance_records', 'locked_months'
  ] loop
    execute format(
      'drop policy if exists "faculty_rw_%I" on public.%I; create policy "faculty_rw_%I" on public.%I for all using (true) with check (true);',
      tbl, tbl, tbl, tbl
    );
  end loop;
end $$;
