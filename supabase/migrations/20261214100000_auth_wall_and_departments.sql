-- Migration: Sign-in wall, phone & account_status, manual approval, 6 canonical departments,
-- public signup department RPC, and delete guard for the last active administrator.

begin;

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

-- Read-only public RPC for the Sign Up department dropdown (no PII exposed)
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

-- Seed the 6 canonical Mount Tiyi College departments idempotently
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

drop trigger if exists on_auth_user_confirmed_faculty on auth.users;
drop function if exists private.activate_verified_approved_faculty();

commit;
