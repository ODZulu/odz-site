-- Tier 1 database tests for MVA-372: fitness center. Access, entry rules, leaderboard fixtures,
-- void and correction audit, removed and departed members. One rolled-back transaction, fake data.

begin;

do $$
declare
  v_adm uuid := '00000000-0000-0000-0000-0000000000d1'; -- Admin
  v_cmd uuid := '00000000-0000-0000-0000-0000000000d2'; -- Command (manage_fitness inherited)
  v_a   uuid := '00000000-0000-0000-0000-0000000000d3'; -- Member
  v_b   uuid := '00000000-0000-0000-0000-0000000000d4'; -- Member
  v_c   uuid := '00000000-0000-0000-0000-0000000000d5'; -- Member
  v_pend uuid := '00000000-0000-0000-0000-0000000000d6'; -- pending
  t_cmd uuid; t_og uuid; t_mem uuid; t_recruit uuid;
  ch uuid; ev_sum uuid; ev_time uuid; ev_last uuid;
  e_a uuid; e_b uuid;
  today date;
  got text;
  n integer;
  stmt text;
begin
  select id into t_cmd from public.tiers where name = 'Command';
  select id into t_og from public.tiers where name = 'Old Guard';
  select id into t_mem from public.tiers where name = 'Member';
  select id into t_recruit from public.tiers where name = 'Recruit';
  today := public.phoenix_today();

  insert into public.invites (code, tier_id)
  select 'fitfake0000000' || to_char(g, 'FM00'), t_recruit from generate_series(10, 15) g;
  insert into auth.users (id, email, aud, role, raw_user_meta_data) values
    (v_adm,  'fit-adm@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"fitfake000000010"}'),
    (v_cmd,  'fit-cmd@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"fitfake000000011"}'),
    (v_a,    'fit-a@example.invalid',    'authenticated', 'authenticated', '{"invite_code":"fitfake000000012"}'),
    (v_b,    'fit-b@example.invalid',    'authenticated', 'authenticated', '{"invite_code":"fitfake000000013"}'),
    (v_c,    'fit-c@example.invalid',    'authenticated', 'authenticated', '{"invite_code":"fitfake000000014"}'),
    (v_pend, 'fit-pend@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"fitfake000000015"}');
  update public.profiles set status = 'approved', is_admin = true, setup_complete = true, callsign = 'Fake-Fit-Adm' where id = v_adm;
  update public.profiles set status = 'approved', tier_id = t_og, setup_complete = true, callsign = 'Fake-Fit-Cmd' where id = v_cmd;
  update public.profiles set tier_id = t_cmd where id = v_cmd;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Fit-A' where id = v_a;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Fit-B' where id = v_b;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Fit-C' where id = v_c;
  update public.profiles set setup_complete = true, callsign = 'Fake-Fit-Pend' where id = v_pend;

  ------------------------------------------------------------------ only manage_fitness sets things up
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.fitness_save_challenge(null, 'Fake', null, today - 10, today + 10); raise exception 'FAIL: a Member created a challenge';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  ch := public.fitness_save_challenge(null, 'Fake January', 'Fake description', today - 10, today + 10);
  begin perform public.fitness_set_challenge_status(ch, 'open'); raise exception 'FAIL: opened a challenge with no events';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'no_events' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  ev_sum := public.fitness_save_event(null, ch, 'Fake ruck', 'distance', 'high', 'sum', 60, now() - interval '1 day', now() + interval '1 day');
  ev_time := public.fitness_save_event(null, ch, 'Fake run', 'time', 'low', 'best', null, now() - interval '1 day', now() + interval '1 day');
  ev_last := public.fitness_save_event(null, ch, 'Fake pushups', 'reps', 'high', 'latest', null, now() - interval '1 day', now() + interval '1 day');
  reset role;

  -- A draft is invisible to members.
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.fitness_challenges;
  if n <> 0 then raise exception 'FAIL: a Member saw a draft challenge'; end if;
  select count(*) into n from public.fitness_events;
  if n <> 0 then raise exception 'FAIL: a Member saw a draft event'; end if;
  begin perform public.fitness_join(ch); raise exception 'FAIL: joined a draft';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not_open' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.fitness_set_challenge_status(ch, 'open');
  reset role;

  ------------------------------------------------------------------ join and log
  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.fitness_log_entry(ev_sum, 5, today); raise exception 'FAIL: logged before joining';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not_joined' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  perform public.fitness_join(ch);
  e_a := public.fitness_log_entry(ev_sum, 10, today);
  perform public.fitness_log_entry(ev_sum, 2.5, today - 1);
  perform public.fitness_log_entry(ev_time, 600, today);
  perform public.fitness_log_entry(ev_time, 540, today);
  perform public.fitness_log_entry(ev_last, 40, today - 2);
  perform public.fitness_log_entry(ev_last, 30, today);
  foreach stmt in array array[
    format('select public.fitness_log_entry(%L, 0, %L)', ev_sum, today),
    format('select public.fitness_log_entry(%L, 1.005, %L)', ev_sum, today),
    format('select public.fitness_log_entry(%L, 1.5, %L)', ev_last, today)
  ] loop
    begin execute stmt; raise exception 'FAIL: bad value accepted: %', stmt;
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'invalid_value' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  end loop;
  begin perform public.fitness_log_entry(ev_sum, 1, today + 1); raise exception 'FAIL: logged a future date';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'invalid_date' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  -- No direct writes, so nobody can log in another member's name.
  begin insert into public.fitness_entries (event_id, profile_id, value, performed_on) values (ev_sum, v_b, 99, today);
    raise exception 'FAIL: direct insert allowed';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  reset role;

  perform set_config('request.jwt.claims', json_build_object('sub', v_b, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.fitness_join(ch);
  e_b := public.fitness_log_entry(ev_sum, 12.5, today);
  perform public.fitness_log_entry(ev_time, 500, today);
  perform public.fitness_log_entry(ev_last, 35, today);
  -- Another member's entry is visible but not editable, voidable or deletable.
  select count(*) into n from public.fitness_entries where id = e_a;
  if n <> 1 then raise exception 'FAIL: members should see each other''s numbers'; end if;
  foreach stmt in array array[
    format('select public.fitness_update_entry(%L, 1, %L)', e_a, today),
    format('select public.fitness_delete_entry(%L)', e_a),
    format('select public.fitness_void_entry(%L, %L)', e_a, 'Fake reason')
  ] loop
    begin execute stmt; raise exception 'FAIL: a member touched another''s entry: %', stmt;
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  end loop;
  reset role;

  ------------------------------------------------------------------ leaderboard fixtures
  perform set_config('request.jwt.claims', json_build_object('sub', v_c, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.fitness_join(ch);
  -- high-wins sum: A 12.5 and B 12.5 tie and share first. One transaction means one timestamp, so
  -- the earliest-entry tie-break is equal here and the callsign orders them.
  select string_agg(place || ':' || callsign || ':' || score::float8, ',') into got from public.fitness_leaderboard(ev_sum);
  if got <> '1:Fake-Fit-A:12.5,1:Fake-Fit-B:12.5' then raise exception 'FAIL: sum board %', got; end if;
  -- low-wins best time: B 500 beats A's best 540.
  select string_agg(place || ':' || callsign || ':' || score::float8, ',') into got from public.fitness_leaderboard(ev_time);
  if got <> '1:Fake-Fit-B:500,2:Fake-Fit-A:540' then raise exception 'FAIL: time board %', got; end if;
  -- latest: A's newest is 30 (not the earlier 40), B's is 35.
  select string_agg(place || ':' || callsign || ':' || score::float8, ',') into got from public.fitness_leaderboard(ev_last);
  if got <> '1:Fake-Fit-B:35,2:Fake-Fit-A:30' then raise exception 'FAIL: latest board %', got; end if;
  -- overall, field of 3: B = 3+3+3, A = 3+2+2, C = 0.
  select string_agg(place || ':' || callsign || ':' || points, ',') into got from public.fitness_standings(ch);
  if got <> '1:Fake-Fit-B:9,2:Fake-Fit-A:7,3:Fake-Fit-C:0' then raise exception 'FAIL: standings %', got; end if;
  reset role;

  ------------------------------------------------------------------ anon and pending see nothing
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  foreach stmt in array array[
    'select count(*) from public.fitness_challenges',
    'select count(*) from public.fitness_entries',
    format('select * from public.fitness_leaderboard(%L)', ev_sum),
    format('select public.fitness_join(%L)', ch)
  ] loop
    begin execute stmt; raise exception 'FAIL: anon ran %', stmt;
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  end loop;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_pend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.fitness_challenges;
  if n <> 0 then raise exception 'FAIL: a pending account saw a challenge'; end if;
  begin perform public.fitness_join(ch); raise exception 'FAIL: a pending account joined';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  ------------------------------------------------------------------ void, and correct after close
  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.fitness_update_entry(e_a, 11, today); raise exception 'FAIL: corrected while open';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'still_open' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  perform public.fitness_void_entry(e_b, 'Fake duplicate');
  select count(*) into n from public.fitness_leaderboard(ev_sum) where callsign = 'Fake-Fit-B';
  if n <> 0 then raise exception 'FAIL: a voided entry stayed in the standings'; end if;
  select count(*) into n from public.fitness_audit
   where action = 'voided' and entity_id = e_b and actor = v_cmd
     and before ->> 'voided_at' is null and after ->> 'void_reason' = 'Fake duplicate';
  if n <> 1 then raise exception 'FAIL: void not audited with before and after'; end if;
  perform public.fitness_set_event_status(ev_sum, 'closed');
  perform public.fitness_update_entry(e_a, 11, today);
  select count(*) into n from public.fitness_audit where action = 'corrected' and entity_id = e_a;
  if n <> 1 then raise exception 'FAIL: correction not audited'; end if;
  reset role;

  begin delete from public.fitness_audit; raise exception 'FAIL: the audit log was deleted';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;

  perform set_config('request.jwt.claims', json_build_object('sub', v_a, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.fitness_log_entry(ev_sum, 1, today); raise exception 'FAIL: logged in a closed event';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not_open' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  begin perform public.fitness_update_entry(e_a, 99, today); raise exception 'FAIL: edited in a closed event';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not_open' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  select count(*) into n from public.fitness_audit;
  if n <> 0 then raise exception 'FAIL: a Member read the audit log'; end if;

  ------------------------------------------------------------------ leaving
  perform public.fitness_leave(ch, true);
  select count(*) into n from public.fitness_leaderboard(ev_time) where callsign = 'Fake-Fit-A';
  if n <> 1 then raise exception 'FAIL: kept entries should stay'; end if;
  perform public.fitness_join(ch);
  perform public.fitness_leave(ch, false);
  select count(*) into n from public.fitness_leaderboard(ev_time) where callsign = 'Fake-Fit-A';
  if n <> 0 then raise exception 'FAIL: entries not kept should be hidden'; end if;
  reset role;

  ------------------------------------------------------------------ removal hides, keeps the rows
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.remove_member(v_b, 'Fake removal');
  select count(*) into n from public.fitness_leaderboard(ev_time);
  if n <> 0 then raise exception 'FAIL: a removed member stayed on the board (got %)', n; end if;
  reset role;
  select count(*) into n from public.fitness_entries where profile_id = v_b;
  if n <> 3 then raise exception 'FAIL: a removed member''s entries should be kept (got %)', n; end if;

  raise notice 'fitness: ALL PASS';
end;
$$;

rollback;
