-- Migration: Safely archive empty active duplicate classes and add partial unique indexes
-- preventing duplicate active Semester, Class, Subject, and Period names.

begin;

-- Safely archive extra EMPTY active duplicate classes (0 students, 0 subjects, 0 sessions),
-- keeping the earliest active row per (semester_id, lower(trim(name))).
-- Non-empty duplicates are deliberately left untouched so no data is ever hidden silently.
with ranked_dups as (
  select
    c.id,
    row_number() over (
      partition by c.semester_id, lower(trim(c.name))
      order by c.created_at asc, c.id asc
    ) as rn
  from public.classes c
  where c.is_archived = false
)
update public.classes c
set
  is_archived = true,
  updated_at = now(),
  updated_by = 'System'
from ranked_dups r
where c.id = r.id
  and r.rn > 1
  and not exists (select 1 from public.students st where st.class_id = c.id)
  and not exists (select 1 from public.subjects sb where sb.class_id = c.id)
  and not exists (select 1 from public.attendance_sessions a where a.class_id = c.id);

create unique index if not exists idx_semesters_active_name_unique
  on public.semesters (lower(trim(name)))
  where is_archived = false;

create unique index if not exists idx_classes_active_name_unique
  on public.classes (semester_id, lower(trim(name)))
  where is_archived = false;

create unique index if not exists idx_subjects_active_name_unique
  on public.subjects (class_id, lower(trim(name)))
  where is_archived = false;

create unique index if not exists idx_periods_active_name_unique
  on public.periods (lower(trim(name)))
  where is_archived = false;

commit;
