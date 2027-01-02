-- MVA-372: fitness center v1. Challenges, competition events, goals, member logs, leaderboards.
--
--   * Any approved account reads non-draft challenges, events, participants, entries and
--     leaderboards. Drafts are visible only with manage_fitness. Anon has no access.
--   * No direct write grants: every change goes through the SECURITY DEFINER functions below.
--     manage_fitness (MVA-370: PT Instructor, Command inherits, Admin passes) runs challenges and
--     events, voids entries with a reason and corrects them once an event is no longer open. Those
--     actions write fitness_audit, which is append only.
--   * A member writes only their own entries, and only while the event is accepting them:
--     challenge open, event open, now inside the window, and the member has joined.
--   * Rankings are computed here, never in the client. An account appears only while approved and
--     joined (or left and chose to keep its entries). Ties share a place and are listed by the
--     earliest entry time.
--   * Overall standings: in each event a place earns (ranked participants in the challenge - place
--     + 1) points and no entry earns 0. Points are summed across the challenge's events.
--   * Notifications wait for MVA-371: fitness_notify() is the single hook and does nothing.
--
-- Additive only: five new tables and new functions.

------------------------------------------------------------------------------
-- Tables
------------------------------------------------------------------------------

create table public.fitness_challenges (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  description text check (description is null or length(description) <= 1000),
  starts_on date not null,
  ends_on date not null,
  status text not null default 'draft' check (status in ('draft', 'open', 'closed')),
  created_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fitness_challenges_dates check (ends_on >= starts_on)
);

create table public.fitness_events (
  id uuid primary key default gen_random_uuid(),
  challenge_id uuid not null references public.fitness_challenges (id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  metric text not null check (metric in ('distance', 'time', 'reps', 'count')),
  rank_order text not null check (rank_order in ('high', 'low')),
  scoring text not null check (scoring in ('sum', 'best', 'latest')),
  goal_value numeric(12, 2) check (goal_value is null or goal_value > 0),
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  status text not null default 'open' check (status in ('open', 'closed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint fitness_events_window check (closes_at > opens_at)
);
create index fitness_events_challenge_idx on public.fitness_events (challenge_id);

create table public.fitness_participants (
  challenge_id uuid not null references public.fitness_challenges (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  joined_at timestamptz not null default now(),
  left_at timestamptz,
  keep_entries boolean not null default false,
  primary key (challenge_id, profile_id)
);

create table public.fitness_entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.fitness_events (id) on delete cascade,
  profile_id uuid not null references public.profiles (id) on delete cascade,
  value numeric(12, 2) not null check (value > 0),  -- miles, seconds, reps or count
  performed_on date not null,
  note text check (note is null or length(note) <= 200),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text check (void_reason is null or length(void_reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index fitness_entries_event_idx on public.fitness_entries (event_id, profile_id);

create table public.fitness_audit (
  id uuid primary key default gen_random_uuid(),
  actor uuid,
  action text not null,
  entity text not null check (entity in ('challenge', 'event', 'entry')),
  entity_id uuid not null,
  before jsonb,
  after jsonb,
  created_at timestamptz not null default now()
);
create index fitness_audit_created_idx on public.fitness_audit (created_at desc);

create function public.fitness_audit_immutable()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'fitness_audit is append only' using errcode = '42501';
end;
$$;
revoke all on function public.fitness_audit_immutable() from public, anon, authenticated;

create trigger fitness_audit_immutable
  before update or delete on public.fitness_audit
  for each row execute function public.fitness_audit_immutable();
create trigger fitness_audit_no_truncate
  before truncate on public.fitness_audit
  for each statement execute function public.fitness_audit_immutable();

------------------------------------------------------------------------------
-- Who appears
------------------------------------------------------------------------------

create function public.fitness_counts(p_challenge uuid, p_profile uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.fitness_participants fp
    join public.profiles p on p.id = fp.profile_id
    where fp.challenge_id = p_challenge and fp.profile_id = p_profile
      and p.status = 'approved' and (fp.left_at is null or fp.keep_entries)
  );
$$;

create function public.fitness_published(p_challenge uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.fitness_challenges c where c.id = p_challenge and c.status <> 'draft');
$$;

revoke all on function public.fitness_counts(uuid, uuid) from public, anon;
revoke all on function public.fitness_published(uuid) from public, anon;
grant execute on function public.fitness_counts(uuid, uuid) to authenticated;
grant execute on function public.fitness_published(uuid) to authenticated;

------------------------------------------------------------------------------
-- RLS: read only
------------------------------------------------------------------------------

alter table public.fitness_challenges enable row level security;
alter table public.fitness_events enable row level security;
alter table public.fitness_participants enable row level security;
alter table public.fitness_entries enable row level security;
alter table public.fitness_audit enable row level security;

revoke all on public.fitness_challenges, public.fitness_events, public.fitness_participants,
  public.fitness_entries, public.fitness_audit from anon, authenticated;
grant select on public.fitness_challenges, public.fitness_events, public.fitness_participants,
  public.fitness_entries, public.fitness_audit to authenticated;

create policy fitness_challenges_select on public.fitness_challenges
  for select to authenticated
  using (public.current_user_is_approved() and (status <> 'draft' or public.has_capability('manage_fitness')));

create policy fitness_events_select on public.fitness_events
  for select to authenticated
  using (public.current_user_is_approved()
         and (public.fitness_published(challenge_id) or public.has_capability('manage_fitness')));

create policy fitness_participants_select on public.fitness_participants
  for select to authenticated
  using (public.current_user_is_approved()
         and (profile_id = auth.uid() or public.has_capability('manage_fitness')
              or public.fitness_counts(challenge_id, profile_id)));

-- Voided entries, and entries of anyone not on the board, stay visible to their owner and managers.
create policy fitness_entries_select on public.fitness_entries
  for select to authenticated
  using (public.current_user_is_approved()
         and (profile_id = auth.uid() or public.has_capability('manage_fitness')
              or (voided_at is null and exists (
                    select 1 from public.fitness_events e
                    where e.id = event_id and public.fitness_published(e.challenge_id)
                      and public.fitness_counts(e.challenge_id, fitness_entries.profile_id)))));

create policy fitness_audit_select on public.fitness_audit
  for select to authenticated using (public.has_capability('manage_fitness'));

------------------------------------------------------------------------------
-- Internal helpers
------------------------------------------------------------------------------

create function public.fitness_log_audit(p_action text, p_entity text, p_id uuid, p_before jsonb, p_after jsonb)
returns void
language sql security definer set search_path = ''
as $$
  insert into public.fitness_audit (actor, action, entity, entity_id, before, after)
  values (auth.uid(), p_action, p_entity, p_id, p_before, p_after);
$$;

-- The one notification hook. A no-op until MVA-371 ships its dispatch.
create function public.fitness_notify(p_kind text, p_challenge uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  return;
end;
$$;

create function public.fitness_require_manager()
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.has_capability('manage_fitness') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
end;
$$;

create function public.fitness_accepting(p_event uuid)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.fitness_events e
    join public.fitness_challenges c on c.id = e.challenge_id
    where e.id = p_event and c.status = 'open' and e.status = 'open'
      and now() >= e.opens_at and now() < e.closes_at
  );
$$;

-- Value and date rules shared by logging and correcting.
create function public.fitness_check_entry(p_event uuid, p_value numeric, p_performed_on date)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  v_metric text;
  c public.fitness_challenges;
begin
  select e.metric into v_metric from public.fitness_events e where e.id = p_event;
  select ch.* into c from public.fitness_challenges ch
  join public.fitness_events e on e.challenge_id = ch.id where e.id = p_event;
  if p_value is null or p_value <= 0 or p_value > 1000000 or round(p_value, 2) <> p_value
     or (v_metric <> 'distance' and trunc(p_value) <> p_value) then
    raise exception 'invalid_value' using errcode = 'P0001';
  end if;
  if p_performed_on is null or p_performed_on < c.starts_on or p_performed_on > c.ends_on
     or p_performed_on > public.phoenix_today() then
    raise exception 'invalid_date' using errcode = 'P0001';
  end if;
end;
$$;

revoke all on function public.fitness_log_audit(text, text, uuid, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.fitness_notify(text, uuid) from public, anon, authenticated;
revoke all on function public.fitness_require_manager() from public, anon, authenticated;
revoke all on function public.fitness_check_entry(uuid, numeric, date) from public, anon, authenticated;
revoke all on function public.fitness_accepting(uuid) from public, anon;
grant execute on function public.fitness_accepting(uuid) to authenticated;

------------------------------------------------------------------------------
-- Manager: challenges and events
------------------------------------------------------------------------------

create function public.fitness_save_challenge(
  p_id uuid, p_name text, p_description text, p_starts_on date, p_ends_on date
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_challenges;
  new_row public.fitness_challenges;
begin
  perform public.fitness_require_manager();
  if length(btrim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'invalid_name' using errcode = 'P0001';
  end if;
  if p_starts_on is null or p_ends_on is null or p_ends_on < p_starts_on then
    raise exception 'invalid_dates' using errcode = 'P0001';
  end if;
  if p_id is null then
    insert into public.fitness_challenges (name, description, starts_on, ends_on, created_by)
    values (btrim(p_name), nullif(btrim(coalesce(p_description, '')), ''), p_starts_on, p_ends_on, auth.uid())
    returning * into new_row;
    perform public.fitness_log_audit('created', 'challenge', new_row.id, null, to_jsonb(new_row));
  else
    select * into old_row from public.fitness_challenges where id = p_id for update;
    if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
    update public.fitness_challenges
       set name = btrim(p_name), description = nullif(btrim(coalesce(p_description, '')), ''),
           starts_on = p_starts_on, ends_on = p_ends_on, updated_at = now()
     where id = p_id returning * into new_row;
    perform public.fitness_log_audit('edited', 'challenge', p_id, to_jsonb(old_row), to_jsonb(new_row));
  end if;
  return new_row.id;
end;
$$;

create function public.fitness_set_challenge_status(p_id uuid, p_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_challenges;
  new_row public.fitness_challenges;
begin
  perform public.fitness_require_manager();
  if p_status is null or p_status not in ('open', 'closed') then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;
  select * into old_row from public.fitness_challenges where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if old_row.status = p_status then return; end if;
  if old_row.status = 'draft' and p_status = 'closed' then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;
  if p_status = 'open' and not exists (select 1 from public.fitness_events where challenge_id = p_id) then
    raise exception 'no_events' using errcode = 'P0001';
  end if;
  update public.fitness_challenges set status = p_status, updated_at = now()
   where id = p_id returning * into new_row;
  perform public.fitness_log_audit(
    case p_status when 'open' then 'opened' else 'closed' end, 'challenge', p_id, to_jsonb(old_row), to_jsonb(new_row));
  if p_status = 'open' then
    perform public.fitness_notify('challenge_opened', p_id);
  end if;
end;
$$;

create function public.fitness_save_event(
  p_id uuid, p_challenge uuid, p_name text, p_metric text, p_rank_order text, p_scoring text,
  p_goal numeric, p_opens_at timestamptz, p_closes_at timestamptz
)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_events;
  new_row public.fitness_events;
begin
  perform public.fitness_require_manager();
  if length(btrim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'invalid_name' using errcode = 'P0001';
  end if;
  if p_metric is null or p_metric not in ('distance', 'time', 'reps', 'count')
     or p_rank_order is null or p_rank_order not in ('high', 'low')
     or p_scoring is null or p_scoring not in ('sum', 'best', 'latest') then
    raise exception 'invalid_rules' using errcode = 'P0001';
  end if;
  if p_goal is not null and (p_goal <= 0 or p_goal > 1000000) then
    raise exception 'invalid_value' using errcode = 'P0001';
  end if;
  if p_opens_at is null or p_closes_at is null or p_closes_at <= p_opens_at then
    raise exception 'invalid_window' using errcode = 'P0001';
  end if;
  if p_id is null then
    if not exists (select 1 from public.fitness_challenges where id = p_challenge) then
      raise exception 'not_found' using errcode = 'P0001';
    end if;
    insert into public.fitness_events (challenge_id, name, metric, rank_order, scoring, goal_value, opens_at, closes_at)
    values (p_challenge, btrim(p_name), p_metric, p_rank_order, p_scoring, p_goal, p_opens_at, p_closes_at)
    returning * into new_row;
    perform public.fitness_log_audit('created', 'event', new_row.id, null, to_jsonb(new_row));
  else
    select * into old_row from public.fitness_events where id = p_id for update;
    if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
    -- Logged values are in the old unit, so the metric is fixed once anything is logged.
    if old_row.metric <> p_metric and exists (select 1 from public.fitness_entries where event_id = p_id) then
      raise exception 'metric_locked' using errcode = 'P0001';
    end if;
    update public.fitness_events
       set name = btrim(p_name), metric = p_metric, rank_order = p_rank_order, scoring = p_scoring,
           goal_value = p_goal, opens_at = p_opens_at, closes_at = p_closes_at, updated_at = now()
     where id = p_id returning * into new_row;
    perform public.fitness_log_audit('edited', 'event', p_id, to_jsonb(old_row), to_jsonb(new_row));
  end if;
  return new_row.id;
end;
$$;

create function public.fitness_set_event_status(p_id uuid, p_status text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_events;
  new_row public.fitness_events;
begin
  perform public.fitness_require_manager();
  if p_status is null or p_status not in ('open', 'closed') then
    raise exception 'invalid_status' using errcode = 'P0001';
  end if;
  select * into old_row from public.fitness_events where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if old_row.status = p_status then return; end if;
  update public.fitness_events set status = p_status, updated_at = now() where id = p_id returning * into new_row;
  perform public.fitness_log_audit(
    case p_status when 'open' then 'opened' else 'closed' end, 'event', p_id, to_jsonb(old_row), to_jsonb(new_row));
end;
$$;

------------------------------------------------------------------------------
-- Members: join, leave, log
------------------------------------------------------------------------------

create function public.fitness_join(p_challenge uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not exists (select 1 from public.fitness_challenges where id = p_challenge and status = 'open') then
    raise exception 'not_open' using errcode = 'P0001';
  end if;
  insert into public.fitness_participants (challenge_id, profile_id)
  values (p_challenge, auth.uid())
  on conflict (challenge_id, profile_id) do update set left_at = null, keep_entries = false;
end;
$$;

create function public.fitness_leave(p_challenge uuid, p_keep boolean)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  update public.fitness_participants
     set left_at = now(), keep_entries = coalesce(p_keep, false)
   where challenge_id = p_challenge and profile_id = auth.uid() and left_at is null;
  if not found then raise exception 'not_joined' using errcode = 'P0001'; end if;
end;
$$;

create function public.fitness_log_entry(p_event uuid, p_value numeric, p_performed_on date, p_note text default null)
returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  v_challenge uuid;
  v_id uuid;
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  -- Share lock: an event being closed at this moment finishes first.
  select challenge_id into v_challenge from public.fitness_events where id = p_event for share;
  if not found or not public.fitness_accepting(p_event) then
    raise exception 'not_open' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.fitness_participants
                 where challenge_id = v_challenge and profile_id = auth.uid() and left_at is null) then
    raise exception 'not_joined' using errcode = 'P0001';
  end if;
  perform public.fitness_check_entry(p_event, p_value, p_performed_on);
  insert into public.fitness_entries (event_id, profile_id, value, performed_on, note)
  values (p_event, auth.uid(), p_value, p_performed_on, nullif(btrim(coalesce(p_note, '')), ''))
  returning id into v_id;
  return v_id;
end;
$$;

-- The owner edits while the event accepts entries. A manager corrects once it no longer does.
create function public.fitness_update_entry(p_entry uuid, p_value numeric, p_performed_on date, p_note text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_entries;
  new_row public.fitness_entries;
  v_open boolean;
  v_owner boolean;
  v_correction boolean;
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into old_row from public.fitness_entries where id = p_entry for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  v_owner := old_row.profile_id = auth.uid();
  v_open := public.fitness_accepting(old_row.event_id);
  v_correction := not v_open and public.has_capability('manage_fitness');
  if not v_owner and not public.has_capability('manage_fitness') then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if old_row.voided_at is not null then raise exception 'voided' using errcode = 'P0001'; end if;
  if not v_correction then
    if not v_owner then raise exception 'still_open' using errcode = 'P0001'; end if;
    if not v_open then raise exception 'not_open' using errcode = 'P0001'; end if;
    if not exists (select 1 from public.fitness_participants fp
                   join public.fitness_events e on e.challenge_id = fp.challenge_id
                   where e.id = old_row.event_id and fp.profile_id = auth.uid() and fp.left_at is null) then
      raise exception 'not_joined' using errcode = 'P0001';
    end if;
  end if;
  perform public.fitness_check_entry(old_row.event_id, p_value, p_performed_on);
  update public.fitness_entries
     set value = p_value, performed_on = p_performed_on,
         note = nullif(btrim(coalesce(p_note, '')), ''), updated_at = now()
   where id = p_entry returning * into new_row;
  if v_correction then
    perform public.fitness_log_audit('corrected', 'entry', p_entry, to_jsonb(old_row), to_jsonb(new_row));
  end if;
end;
$$;

create function public.fitness_delete_entry(p_entry uuid)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_entries;
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select * into old_row from public.fitness_entries where id = p_entry for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if old_row.profile_id <> auth.uid() then raise exception 'not allowed' using errcode = '42501'; end if;
  -- A voided entry is part of the record.
  if old_row.voided_at is not null then raise exception 'voided' using errcode = 'P0001'; end if;
  if not public.fitness_accepting(old_row.event_id) then raise exception 'not_open' using errcode = 'P0001'; end if;
  delete from public.fitness_entries where id = p_entry;
end;
$$;

create function public.fitness_void_entry(p_entry uuid, p_reason text)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  old_row public.fitness_entries;
  new_row public.fitness_entries;
  v_reason text := btrim(coalesce(p_reason, ''));
begin
  perform public.fitness_require_manager();
  if length(v_reason) not between 3 and 300 then
    raise exception 'invalid_reason' using errcode = 'P0001';
  end if;
  select * into old_row from public.fitness_entries where id = p_entry for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if old_row.voided_at is not null then raise exception 'voided' using errcode = 'P0001'; end if;
  update public.fitness_entries
     set voided_at = now(), voided_by = auth.uid(), void_reason = v_reason, updated_at = now()
   where id = p_entry returning * into new_row;
  perform public.fitness_log_audit('voided', 'entry', p_entry, to_jsonb(old_row), to_jsonb(new_row));
end;
$$;

------------------------------------------------------------------------------
-- Rankings
------------------------------------------------------------------------------

create function public.fitness_leaderboard(p_event uuid)
returns table (place integer, profile_id uuid, callsign text, score numeric, entries integer, last_on date, tie_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  ev public.fitness_events;
begin
  select * into ev from public.fitness_events e where e.id = p_event;
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if ev.id is null or not (public.fitness_published(ev.challenge_id) or public.has_capability('manage_fitness')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return query
    with scored as (
      select fe.profile_id as who,
             case ev.scoring
               when 'sum' then sum(fe.value)
               when 'best' then case when ev.rank_order = 'high' then max(fe.value) else min(fe.value) end
               else (array_agg(fe.value order by fe.performed_on desc, fe.created_at desc, fe.id))[1]
             end as total,
             case ev.scoring
               when 'sum' then min(fe.created_at)
               when 'best' then (array_agg(fe.created_at order by
                   case when ev.rank_order = 'high' then -fe.value else fe.value end, fe.created_at))[1]
               else (array_agg(fe.created_at order by fe.performed_on desc, fe.created_at desc, fe.id))[1]
             end as reached,
             count(*)::integer as n,
             max(fe.performed_on) as latest_day
      from public.fitness_entries fe
      where fe.event_id = p_event and fe.voided_at is null
        and public.fitness_counts(ev.challenge_id, fe.profile_id)
      group by fe.profile_id
    )
    select (rank() over (order by case when ev.rank_order = 'high' then -s.total else s.total end))::integer,
           s.who, p.callsign, s.total, s.n, s.latest_day, s.reached
    from scored s
    join public.profiles p on p.id = s.who
    order by 1, s.reached, p.callsign;
end;
$$;

create function public.fitness_standings(p_challenge uuid)
returns table (place integer, profile_id uuid, callsign text, points integer, events_entered integer)
language plpgsql stable security definer set search_path = ''
as $$
#variable_conflict use_column
declare
  v_field integer;
begin
  if not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not (public.fitness_published(p_challenge) or public.has_capability('manage_fitness')) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  select count(*) into v_field from public.fitness_participants fp
   where fp.challenge_id = p_challenge and public.fitness_counts(p_challenge, fp.profile_id);
  return query
    with results as (
      select b.profile_id as who, (v_field - b.place + 1) as pts, b.tie_at as reached
      from public.fitness_events e
      cross join lateral public.fitness_leaderboard(e.id) b
      where e.challenge_id = p_challenge
    ),
    totals as (
      select fp.profile_id as who, coalesce(sum(r.pts), 0)::integer as total,
             count(r.who)::integer as entered, min(r.reached) as first_reached
      from public.fitness_participants fp
      left join results r on r.who = fp.profile_id
      where fp.challenge_id = p_challenge and public.fitness_counts(p_challenge, fp.profile_id)
      group by fp.profile_id
    )
    select (rank() over (order by t.total desc))::integer, t.who, p.callsign, t.total, t.entered
    from totals t
    join public.profiles p on p.id = t.who
    order by 1, t.first_reached nulls last, p.callsign;
end;
$$;

------------------------------------------------------------------------------
-- Grants
------------------------------------------------------------------------------

do $$
declare
  fn text;
begin
  foreach fn in array array[
    'fitness_save_challenge(uuid, text, text, date, date)',
    'fitness_set_challenge_status(uuid, text)',
    'fitness_save_event(uuid, uuid, text, text, text, text, numeric, timestamptz, timestamptz)',
    'fitness_set_event_status(uuid, text)',
    'fitness_join(uuid)',
    'fitness_leave(uuid, boolean)',
    'fitness_log_entry(uuid, numeric, date, text)',
    'fitness_update_entry(uuid, numeric, date, text)',
    'fitness_delete_entry(uuid)',
    'fitness_void_entry(uuid, text)',
    'fitness_leaderboard(uuid)',
    'fitness_standings(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end;
$$;
