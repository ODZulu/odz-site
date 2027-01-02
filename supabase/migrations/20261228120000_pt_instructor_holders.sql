-- MVA-370: PT Instructor designation, and the holder rule for every designation.
--
--   * New capability manage_fitness and designation PT Instructor (office seat: Command and Old
--     Guard only). Command inherits it through has_capability() (MVA-220); inheritance is not a
--     holder.
--   * designations.max_holders becomes optional (null = no limit) and every current designation,
--     Shop Manager included, is set to no limit. assign_designation() needs no change: a null cap
--     never compares as full.
--   * Minimum of one: once a designation has a holder, nothing may leave it with none. A holder is
--     an approved account that is still eligible. Enforced by triggers, so revoke, remove, retire,
--     suspend, demote and direct SQL all meet the same rule. No bypass: assign a replacement first.
--     Deleting an account outright is not blocked (the app only hard-deletes removed accounts).
--   * A demotion that goes through (another holder exists) vacates the office designations the
--     account is no longer eligible for, and logs each as revoked.
--   * A refused statement rolls back anything it wrote, so the app records the refusal with a
--     second call, log_designation_refusal(), which writes only what the database confirms.
--
-- Additive: no table, column or row is removed. It does change existing things: max_holders
-- loses NOT NULL and its values become null, and the designation_audit action check is widened.

alter table public.designations alter column max_holders drop not null;
alter table public.designations alter column max_holders drop default;

insert into public.capabilities (key, description) values
  ('manage_fitness', 'Run the fitness center: challenges, events, entries and disputes (PT Instructor)');

insert into public.designations (name, description, capability_key, office_seat, max_holders) values
  ('PT Instructor', 'Runs the fitness center: creates challenges and events, manages entries and disputes', 'manage_fitness', true, null);

update public.designations set max_holders = null where max_holders is not null;

alter table public.designation_audit drop constraint designation_audit_action_check;
alter table public.designation_audit
  add constraint designation_audit_action_check check (action in ('assigned', 'revoked', 'refused'));

------------------------------------------------------------------------------
-- Who counts as a holder
------------------------------------------------------------------------------

create function public.designation_counts(p_designation uuid, p_status text, p_tier uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select p_status = 'approved' and exists (
    select 1 from public.designations d
    where d.id = p_designation
      and (not d.office_seat or exists (select 1 from public.tiers t where t.id = p_tier and t.seat_group is not null))
  );
$$;

create function public.designation_has_other_holder(p_designation uuid, p_profile uuid)
returns boolean
language sql volatile security definer set search_path = ''
as $$
  select exists (
    select 1 from public.member_designations md
    join public.profiles p on p.id = md.profile_id
    where md.designation_id = p_designation
      and md.profile_id <> p_profile
      and public.designation_counts(p_designation, p.status, p.tier_id)
  );
$$;

revoke all on function public.designation_counts(uuid, text, uuid) from public, anon, authenticated;
revoke all on function public.designation_has_other_holder(uuid, uuid) from public, anon, authenticated;

------------------------------------------------------------------------------
-- Revoking or clearing an assignment
------------------------------------------------------------------------------

create function public.member_designations_last_holder()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  prof public.profiles;
begin
  -- Same lock as assign_designation(), so two simultaneous revokes cannot both succeed.
  perform pg_advisory_xact_lock(hashtext('odz.designation.' || old.designation_id::text));
  select * into prof from public.profiles where id = old.profile_id;
  -- Not found: the account itself is being deleted (cascade).
  if found
     and public.designation_counts(old.designation_id, prof.status, prof.tier_id)
     and not public.designation_has_other_holder(old.designation_id, old.profile_id) then
    raise exception 'last_holder: %', (select d.name from public.designations d where d.id = old.designation_id)
      using errcode = 'P0001';
  end if;
  return old;
end;
$$;

revoke all on function public.member_designations_last_holder() from public, anon, authenticated;

create trigger member_designations_last_holder
  before delete on public.member_designations
  for each row execute function public.member_designations_last_holder();

------------------------------------------------------------------------------
-- Changing an account's status or tier
------------------------------------------------------------------------------
-- The name matters: BEFORE triggers run alphabetically, and this one must see the tier after
-- profiles_guard has applied the Command release rule.

create function public.profiles_last_holder()
returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  held record;
  blocked text[] := '{}';
begin
  for held in
    select d.id, d.name from public.member_designations md
    join public.designations d on d.id = md.designation_id
    where md.profile_id = old.id
    order by d.id
  loop
    if public.designation_counts(held.id, old.status, old.tier_id)
       and not public.designation_counts(held.id, new.status, new.tier_id) then
      perform pg_advisory_xact_lock(hashtext('odz.designation.' || held.id::text));
      if not public.designation_has_other_holder(held.id, old.id) then
        blocked := blocked || held.name;
      end if;
    end if;
  end loop;
  if cardinality(blocked) > 0 then
    raise exception 'last_holder: %', (select string_agg(n, ', ' order by n) from unnest(blocked) n)
      using errcode = 'P0001';
  end if;
  return new;
end;
$$;

revoke all on function public.profiles_last_holder() from public, anon, authenticated;

create trigger profiles_last_holder
  before update of status, tier_id on public.profiles
  for each row execute function public.profiles_last_holder();

create function public.profiles_vacate_ineligible()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  -- Whatever the status: a suspended account demoted now must not get the seat back later.
  if not exists (select 1 from public.tiers t where t.id = new.tier_id and t.seat_group is not null) then
    with gone as (
      delete from public.member_designations md
      using public.designations d
      where md.profile_id = new.id and d.id = md.designation_id and d.office_seat
      returning d.name
    )
    insert into public.designation_audit (profile_id, callsign, designation_name, action, actor_id)
    select new.id, new.callsign, gone.name, 'revoked', auth.uid() from gone;
  end if;
  return null;
end;
$$;

revoke all on function public.profiles_vacate_ineligible() from public, anon, authenticated;

create trigger profiles_vacate_ineligible
  after update of tier_id on public.profiles
  for each row execute function public.profiles_vacate_ineligible();

------------------------------------------------------------------------------
-- Recording a refused attempt
------------------------------------------------------------------------------
-- p_names are the designations named in the refusal. Writes a 'refused' row only for those where
-- p_profile really is the only holder, and only for callers who could have attempted the change.

create function public.log_designation_refusal(p_profile uuid, p_names text[])
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not (public.has_capability('edit_roster') or public.has_capability('approve_members')) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  insert into public.designation_audit (profile_id, callsign, designation_name, action, actor_id)
  select p.id, p.callsign, d.name, 'refused', auth.uid()
  from public.member_designations md
  join public.profiles p on p.id = md.profile_id
  join public.designations d on d.id = md.designation_id
  where md.profile_id = p_profile
    and d.name = any (p_names)
    and public.designation_counts(d.id, p.status, p.tier_id)
    and not public.designation_has_other_holder(d.id, p.id);
end;
$$;

revoke all on function public.log_designation_refusal(uuid, text[]) from public, anon;
grant execute on function public.log_designation_refusal(uuid, text[]) to authenticated;
