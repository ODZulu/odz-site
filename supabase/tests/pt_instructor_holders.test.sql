-- Tier 1 database tests for MVA-370: PT Instructor, many holders, never fewer than one once
-- filled (revoke, remove, suspend, demote, retire), refusal logging, no cross-capability access.
-- Plain SQL, one rolled-back transaction, fake data only.

begin;

do $$
declare
  v_adm uuid := '00000000-0000-0000-0000-0000000000e1'; -- Admin
  v_cmd uuid := '00000000-0000-0000-0000-0000000000e2'; -- Command
  v_og1 uuid := '00000000-0000-0000-0000-0000000000e3'; -- Old Guard
  v_og2 uuid := '00000000-0000-0000-0000-0000000000e4'; -- Old Guard
  v_low uuid := '00000000-0000-0000-0000-0000000000e5'; -- moves through the ineligible tiers
  t_cmd uuid; t_og uuid; t_mem uuid; t_recruit uuid;
  d_pt uuid; d_tre uuid; d_shop uuid;
  tier_name text;
  held_cap text;
  stmt text;
  n integer;
begin
  select id into t_cmd from public.tiers where name = 'Command';
  select id into t_og from public.tiers where name = 'Old Guard';
  select id into t_mem from public.tiers where name = 'Member';
  select id into t_recruit from public.tiers where name = 'Recruit';

  ------------------------------------------------------------------ seed row
  select id into d_pt from public.designations
   where name = 'PT Instructor' and capability_key = 'manage_fitness' and office_seat and max_holders is null;
  if d_pt is null then raise exception 'FAIL: PT Instructor should be an uncapped office seat with manage_fitness'; end if;
  select count(*) into n from public.designations where max_holders is not null;
  if n <> 0 then raise exception 'FAIL: no designation should keep a holder cap (got %)', n; end if;
  select id into d_tre from public.designations where name = 'Treasurer';
  select id into d_shop from public.designations where name = 'Shop Manager';

  insert into public.invites (code, tier_id)
  select 'ptifake0000000' || to_char(g, 'FM00'), t_recruit from generate_series(10, 14) g;
  insert into auth.users (id, email, aud, role, raw_user_meta_data) values
    (v_adm, 'pti-adm@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"ptifake000000010"}'),
    (v_cmd, 'pti-cmd@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"ptifake000000011"}'),
    (v_og1, 'pti-og1@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"ptifake000000012"}'),
    (v_og2, 'pti-og2@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"ptifake000000013"}'),
    (v_low, 'pti-low@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"ptifake000000014"}');
  update public.profiles set status = 'approved', is_admin = true, setup_complete = true, callsign = 'Fake-Pti-Adm' where id = v_adm;
  update public.profiles set status = 'approved', tier_id = t_og, setup_complete = true, callsign = 'Fake-Pti-Cmd' where id = v_cmd;
  update public.profiles set tier_id = t_cmd where id = v_cmd;
  update public.profiles set status = 'approved', tier_id = t_og, setup_complete = true, callsign = 'Fake-Pti-Og1' where id = v_og1;
  update public.profiles set status = 'approved', tier_id = t_og, setup_complete = true, callsign = 'Fake-Pti-Og2' where id = v_og2;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Pti-Low' where id = v_low;

  ------------------------------------------------------------------ Command inherits; inheritance is not a holder
  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if not public.has_capability('manage_fitness') then raise exception 'FAIL: Command should inherit manage_fitness'; end if;
  select count(*) into n from public.designations_overview() where name = 'PT Instructor' and holder_count = 0;
  if n <> 1 then raise exception 'FAIL: an unfilled PT Instructor should read as vacant'; end if;
  reset role;

  ------------------------------------------------------------------ eligibility
  foreach tier_name in array array['Member', 'Contractor', 'Prospect', 'Recruit'] loop
    update public.profiles set tier_id = (select id from public.tiers where name = tier_name) where id = v_low;
    perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    set local role authenticated;
    begin perform public.assign_designation(v_low, d_pt); raise exception 'FAIL: PT Instructor assigned to a %', tier_name;
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not_eligible_tier' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
    reset role;
  end loop;

  ------------------------------------------------------------------ one holder: every way of losing them is refused
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  perform public.assign_designation(v_og1, d_pt);
  set local role authenticated;
  foreach stmt in array array[
    format('select public.revoke_designation(%L, %L)', v_og1, d_pt),
    format('select public.remove_member(%L, %L)', v_og1, 'Fake removal'),
    format('select public.retire_member(%L, null)', v_og1),
    format('update public.profiles set status = %L where id = %L', 'suspended', v_og1),
    format('update public.profiles set tier_id = %L where id = %L', t_mem, v_og1)
  ] loop
    begin execute stmt; raise exception 'FAIL: allowed to empty a designation: %', stmt;
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if;
      if sqlerrm <> 'last_holder: PT Instructor' then raise exception 'FAIL: wrong error % for %', sqlerrm, stmt; end if; end;
  end loop;
  perform public.log_designation_refusal(v_og1, array['PT Instructor']);
  reset role;
  select count(*) into n from public.profiles p join public.member_designations md on md.profile_id = p.id
   where p.id = v_og1 and p.status = 'approved' and p.tier_id = t_og and md.designation_id = d_pt;
  if n <> 1 then raise exception 'FAIL: a refused change should leave the holder as they were'; end if;
  select count(*) into n from public.designation_audit
   where profile_id = v_og1 and action = 'refused' and designation_name = 'PT Instructor' and actor_id = v_adm;
  if n <> 1 then raise exception 'FAIL: the refusal should be logged once'; end if;

  -- Holding it grants manage_fitness and nothing else.
  perform set_config('request.jwt.claims', json_build_object('sub', v_og1, 'role', 'authenticated')::text, true);
  set local role authenticated;
  if not public.has_capability('manage_fitness') then raise exception 'FAIL: PT Instructor should have manage_fitness'; end if;
  foreach held_cap in array array['manage_treasury', 'manage_inventory', 'manage_shop', 'edit_roster'] loop
    if public.has_capability(held_cap) then raise exception 'FAIL: PT Instructor should not have %', held_cap; end if;
  end loop;
  if public.treasury_can_manage() then raise exception 'FAIL: PT Instructor can write the treasury'; end if;
  begin perform public.assign_designation(v_og2, d_pt); raise exception 'FAIL: PT Instructor edited the roster';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  begin perform public.log_designation_refusal(v_og1, array['PT Instructor']); raise exception 'FAIL: a caller without roster rights logged a refusal';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  ------------------------------------------------------------------ many holders; revoke works while one remains
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  perform public.assign_designation(v_og2, d_pt);
  perform public.assign_designation(v_og1, d_tre);
  perform public.assign_designation(v_og2, d_tre);
  perform public.assign_designation(v_og1, d_shop);
  perform public.assign_designation(v_low, d_shop);
  select count(*) into n from public.member_designations where designation_id in (d_pt, d_tre, d_shop);
  if n <> 6 then raise exception 'FAIL: PT Instructor, Treasurer and Shop Manager should each take two holders (got %)', n; end if;

  -- Nothing to refuse, nothing logged.
  select count(*) into n from public.designation_audit where action = 'refused';
  perform public.log_designation_refusal(v_og1, array['PT Instructor']);
  if (select count(*) from public.designation_audit where action = 'refused') <> n then
    raise exception 'FAIL: a refusal was logged while another holder exists';
  end if;

  -- Demotion goes through and vacates only the office seats, each logged.
  set local role authenticated;
  update public.profiles set tier_id = t_mem where id = v_og1;
  reset role;
  select count(*) into n from public.member_designations where profile_id = v_og1;
  if n <> 1 or not exists (select 1 from public.member_designations where profile_id = v_og1 and designation_id = d_shop) then
    raise exception 'FAIL: demotion should keep Shop Manager and vacate the office seats';
  end if;
  select count(*) into n from public.designation_audit where profile_id = v_og1 and action = 'revoked' and actor_id = v_adm;
  if n <> 2 then raise exception 'FAIL: each vacated seat should be logged (got %)', n; end if;

  -- og2 is now the only PT Instructor and Treasurer: both are named.
  begin update public.profiles set status = 'suspended' where id = v_og2; raise exception 'FAIL: suspended the last holder';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if;
    if sqlerrm <> 'last_holder: PT Instructor, Treasurer' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;

  -- With replacements in place, suspend and then revoke both work.
  perform public.assign_designation(v_cmd, d_pt);
  perform public.assign_designation(v_cmd, d_tre);
  update public.profiles set status = 'suspended' where id = v_og2;
  -- A suspended account does not count, so Command is the last holder again.
  begin perform public.revoke_designation(v_cmd, d_pt); raise exception 'FAIL: a suspended account counted as a holder';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'last_holder: PT Instructor' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  -- Their own assignment can still be cleared: it was not counting.
  perform public.revoke_designation(v_low, d_shop);

  -- A suspended account that is demoted loses its office seats too.
  update public.profiles set tier_id = t_mem where id = v_og2;
  select count(*) into n from public.member_designations where profile_id = v_og2;
  if n <> 0 then raise exception 'FAIL: a suspended, demoted account kept an office seat (got %)', n; end if;

  -- Remove and retire succeed when another holder exists.
  perform public.assign_designation(v_low, d_shop);
  perform public.remove_member(v_low, 'Fake removal with another holder');

  -- Deleting an account outright is not blocked by the rule.
  delete from auth.users where id = v_og1;
  select count(*) into n from public.member_designations where profile_id = v_og1;
  if n <> 0 then raise exception 'FAIL: account deletion should cascade'; end if;

  raise notice 'pt instructor and holder rule: ALL PASS';
end;
$$;

rollback;
