-- Migration: Remove the empty archived duplicate "Sem I" (sem-bb190dfc-c709-4517-91e8-a3a432f1255d)
-- and its 4 empty "B.A. English" classes (all verified 0 students, 0 subjects, 0 sessions).
-- Safe no-op on fresh databases or if any dependent rows exist.

begin;

delete from public.classes c
where (c.is_archived = true or c.semester_id = 'sem-bb190dfc-c709-4517-91e8-a3a432f1255d')
  and not exists (select 1 from public.students st where st.class_id = c.id)
  and not exists (select 1 from public.subjects sb where sb.class_id = c.id)
  and not exists (select 1 from public.attendance_sessions a where a.class_id = c.id);

delete from public.semesters s
where s.id = 'sem-bb190dfc-c709-4517-91e8-a3a432f1255d'
  and s.is_archived = true
  and not exists (select 1 from public.classes c where c.semester_id = s.id)
  and not exists (select 1 from public.subjects sb where sb.semester_id = s.id)
  and not exists (select 1 from public.attendance_sessions a where a.semester_id = s.id);

commit;
