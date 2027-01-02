-- Tier 1 database tests for MVA-212: profile pictures. Plain SQL, one rolled-back transaction,
-- fake data only. The profile column, RPCs and removal trigger run on any Postgres with the
-- migrations; the bucket and storage policy checks run when the storage schema exists (the local
-- Supabase stack, a branch database, dev) and are skipped, with a notice, on bare Postgres.

begin;

do $$
declare
  v_adm  uuid := '00000000-0000-0000-0000-0000000000a1';
  v_cmd  uuid := '00000000-0000-0000-0000-0000000000c1';
  v_mem  uuid := '00000000-0000-0000-0000-0000000000b1';
  v_mem2 uuid := '00000000-0000-0000-0000-0000000000b2';
  v_pend uuid := '00000000-0000-0000-0000-0000000000d1';
  v_ret  uuid := '00000000-0000-0000-0000-0000000000e1';
  t_cmd uuid; t_og uuid; t_mem uuid; t_recruit uuid;
  p_mem  text; p_mem_new text; p_mem2 text; p_pend text; p_old text; p_ret text;
  n integer;
  s_ok boolean := to_regclass('storage.objects') is not null;
begin
  select id into t_cmd from public.tiers where name = 'Command';
  select id into t_og from public.tiers where name = 'Old Guard';
  select id into t_mem from public.tiers where name = 'Member';
  select id into t_recruit from public.tiers where name = 'Recruit';

  insert into public.invites (code, tier_id)
  select 'avfake00000000' || g, t_recruit from generate_series(10, 15) g;
  insert into auth.users (id, email, aud, role, raw_user_meta_data) values
    (v_adm,  'adm@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"avfake0000000010"}'),
    (v_cmd,  'cmd@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"avfake0000000011"}'),
    (v_mem,  'mem@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"avfake0000000012"}'),
    (v_mem2, 'mem2@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"avfake0000000013"}'),
    (v_pend, 'pend@example.invalid', 'authenticated', 'authenticated', '{"invite_code":"avfake0000000014"}'),
    (v_ret,  'ret@example.invalid',  'authenticated', 'authenticated', '{"invite_code":"avfake0000000015"}');
  update public.profiles set status = 'approved', is_admin = true, setup_complete = true, callsign = 'Fake-Adm' where id = v_adm;
  update public.profiles set status = 'approved', tier_id = t_og, setup_complete = true, callsign = 'Fake-Cmd' where id = v_cmd;
  update public.profiles set tier_id = t_cmd where id = v_cmd;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Mem' where id = v_mem;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Mem2' where id = v_mem2;
  update public.profiles set callsign = 'Fake-Pend' where id = v_pend;
  update public.profiles set status = 'approved', tier_id = t_mem, setup_complete = true, callsign = 'Fake-Ret' where id = v_ret;

  p_ret     := v_ret  || '/55555555-5555-4555-8555-555555555555.webp';
  p_mem     := v_mem  || '/11111111-1111-4111-8111-111111111111.webp';
  p_mem_new := v_mem  || '/22222222-2222-4222-8222-222222222222.jpg';
  p_mem2    := v_mem2 || '/33333333-3333-4333-8333-333333333333.png';
  p_pend    := v_pend || '/44444444-4444-4444-8444-444444444444.webp';

  ------------------------------------------------------------------ nobody has a picture yet
  select count(*) into n from public.profiles where avatar_path is not null;
  if n <> 0 then raise exception 'FAIL: migration set a picture on existing rows (%)', n; end if;

  ------------------------------------------------------------------ the column's shape check
  begin update public.profiles set avatar_path = '../x.webp' where id = v_mem; raise exception 'FAIL: traversal path accepted';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  begin update public.profiles set avatar_path = v_mem2 || '/11111111-1111-4111-8111-111111111111.webp' where id = v_mem; raise exception 'FAIL: another member folder accepted';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  begin update public.profiles set avatar_path = v_mem || '/11111111-1111-4111-8111-111111111111.gif' where id = v_mem; raise exception 'FAIL: .gif accepted';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;

  ------------------------------------------------------------------ set_own_avatar
  perform set_config('request.jwt.claims', json_build_object('sub', v_mem, 'role', 'authenticated')::text, true);
  set local role authenticated;
  -- direct writes stay closed
  begin update public.profiles set avatar_path = p_mem where id = v_mem; raise exception 'FAIL: member wrote avatar_path directly';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  -- someone else's folder is refused
  begin perform public.set_own_avatar(p_mem2); raise exception 'FAIL: set a path in another folder';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'invalid_path' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  begin perform public.set_own_avatar('nonsense'); raise exception 'FAIL: set a junk path';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  -- first upload: nothing old to delete
  p_old := public.set_own_avatar(p_mem);
  if p_old is not null then raise exception 'FAIL: first set returned an old path (%)', p_old; end if;
  -- replace: the old path comes back so the client deletes that object
  p_old := public.set_own_avatar(p_mem_new);
  if p_old is distinct from p_mem then raise exception 'FAIL: replace did not return the old path (%)', p_old; end if;
  select count(*) into n from public.profiles where id = v_mem and avatar_path = p_mem_new;
  if n <> 1 then raise exception 'FAIL: path not recorded'; end if;
  reset role;

  -- a pending account cannot set one
  perform set_config('request.jwt.claims', json_build_object('sub', v_pend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.set_own_avatar(p_pend); raise exception 'FAIL: pending account set a picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  -- anon cannot call either function
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin perform public.set_own_avatar(p_mem); raise exception 'FAIL: anon set a picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  begin perform public.clear_avatar(v_mem); raise exception 'FAIL: anon cleared a picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  reset role;

  ------------------------------------------------------------------ clear_avatar
  -- another plain member cannot clear mine
  perform set_config('request.jwt.claims', json_build_object('sub', v_mem2, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.clear_avatar(v_mem); raise exception 'FAIL: member cleared another member picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;
  -- Command (edit_roster) can remove another member's picture and gets the path back
  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  p_old := public.clear_avatar(v_mem);
  if p_old is distinct from p_mem_new then raise exception 'FAIL: Command clear did not return the path (%)', p_old; end if;
  -- ... but cannot set (replace) it for them: the function only ever writes the caller's own row
  begin perform public.set_own_avatar(p_mem); raise exception 'FAIL: Command set a path in another member folder';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'invalid_path' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  select count(*) into n from public.profiles where id = v_mem and avatar_path is not null;
  if n <> 0 then raise exception 'FAIL: Command set another member picture'; end if;
  reset role;
  -- the owner can clear their own; clearing an empty one returns null
  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  p_old := public.clear_avatar(v_cmd);
  if p_old is not null then raise exception 'FAIL: clearing an empty picture returned a path'; end if;
  reset role;

  ------------------------------------------------------------------ retired members (20261220120000)
  -- picture set while approved, then retired by a trusted update (no JWT)
  update public.profiles set avatar_path = p_ret where id = v_ret;
  update public.profiles set status = 'retired' where id = v_ret;
  perform set_config('request.jwt.claims', json_build_object('sub', v_ret, 'role', 'authenticated')::text, true);
  set local role authenticated;
  -- cannot set or replace
  begin perform public.set_own_avatar(v_ret || '/66666666-6666-4666-8666-666666666666.webp'); raise exception 'FAIL: retired member set a picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  -- cannot clear someone else's
  begin perform public.clear_avatar(v_mem); raise exception 'FAIL: retired member cleared another picture';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  -- can clear their own and gets the path back
  p_old := public.clear_avatar(v_ret);
  if p_old is distinct from p_ret then raise exception 'FAIL: retired clear did not return the path (%)', p_old; end if;
  select count(*) into n from public.profiles where id = v_ret and avatar_path is null;
  if n <> 1 then raise exception 'FAIL: retired member picture not cleared'; end if;
  reset role;
  -- a pending account still cannot clear (nothing to clear, but the gate holds)
  perform set_config('request.jwt.claims', json_build_object('sub', v_pend, 'role', 'authenticated')::text, true);
  set local role authenticated;
  begin perform public.clear_avatar(v_pend); raise exception 'FAIL: pending account cleared';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; if sqlerrm <> 'not allowed' then raise exception 'FAIL: wrong error %', sqlerrm; end if; end;
  reset role;

  ------------------------------------------------------------------ soft removal clears the picture and queues the object
  update public.profiles set avatar_path = p_mem2 where id = v_mem2;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform public.remove_member(v_mem2, 'Fake reason');
  select count(*) into n from public.avatar_removals;
  if n <> 1 then raise exception 'FAIL: removal did not queue the object (%)', n; end if;
  reset role;
  select count(*) into n from public.profiles where id = v_mem2 and status = 'removed' and avatar_path is null;
  if n <> 1 then raise exception 'FAIL: removed member still has a picture on the profile'; end if;
  select count(*) into n from public.avatar_removals where path = p_mem2 and profile_id = v_mem2;
  if n <> 1 then raise exception 'FAIL: queued row wrong'; end if;

  -- the queue is Admin-only
  perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.avatar_removals;
  if n <> 0 then raise exception 'FAIL: Command read the removal queue'; end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(*) into n from public.avatar_removals;
  if n <> 1 then raise exception 'FAIL: Admin cannot read the removal queue'; end if;
  delete from public.avatar_removals where path = p_mem2;
  reset role;
  perform set_config('request.jwt.claims', '{"role":"anon"}', true);
  set local role anon;
  begin perform 1 from public.avatar_removals; raise exception 'FAIL: anon read the removal queue';
  exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
  reset role;

  ------------------------------------------------------------------ storage bucket and policies
  if not s_ok then
    raise notice 'profile_avatars: storage schema not present, bucket checks skipped';
  else
    select count(*) into n from storage.buckets where id = 'avatars' and public = false
      and file_size_limit = 2097152 and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];
    if n <> 1 then raise exception 'FAIL: avatars bucket missing, public, or wrong limits'; end if;

    -- seed two objects as the service role (bypasses RLS): mem's and a foreign-looking one
    set local role postgres;
    perform set_config('request.jwt.claims', '', true);
    insert into storage.objects (bucket_id, name) values ('avatars', p_mem), ('avatars', p_pend);
    -- the bulk-delete guard in Storage refuses plain deletes unless a test opts in
    perform set_config('storage.allow_delete_query', 'true', true);

    -- anon: sees nothing, writes nothing, deletes nothing
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    set local role anon;
    select count(*) into n from storage.objects where bucket_id = 'avatars';
    if n <> 0 then raise exception 'FAIL: anon can read avatar objects (%)', n; end if;
    begin insert into storage.objects (bucket_id, name) values ('avatars', v_mem || '/55555555-5555-4555-8555-555555555555.webp');
      raise exception 'FAIL: anon uploaded an avatar';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    delete from storage.objects where bucket_id = 'avatars';
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: anon deleted avatar objects'; end if;
    reset role;

    -- a pending (not yet approved) account reads and writes nothing
    perform set_config('request.jwt.claims', json_build_object('sub', v_pend, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from storage.objects where bucket_id = 'avatars';
    if n <> 0 then raise exception 'FAIL: pending account can read avatar objects (%)', n; end if;
    begin insert into storage.objects (bucket_id, name) values ('avatars', p_pend);
      raise exception 'FAIL: pending account uploaded an avatar';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    reset role;

    -- an approved member reads every avatar, uploads only into their own folder, to the exact path shape
    perform set_config('request.jwt.claims', json_build_object('sub', v_mem, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from storage.objects where bucket_id = 'avatars';
    if n <> 2 then raise exception 'FAIL: member cannot read avatar objects (%)', n; end if;
    insert into storage.objects (bucket_id, name) values ('avatars', p_mem_new);
    begin insert into storage.objects (bucket_id, name) values ('avatars', v_mem2 || '/66666666-6666-4666-8666-666666666666.webp');
      raise exception 'FAIL: member uploaded into another member folder';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    begin insert into storage.objects (bucket_id, name) values ('avatars', v_mem || '/not-a-uuid.webp');
      raise exception 'FAIL: bad object name accepted';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    begin insert into storage.objects (bucket_id, name) values ('avatars', v_mem || '/77777777-7777-4777-8777-777777777777.gif');
      raise exception 'FAIL: .gif object accepted';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    -- replacing means deleting the old object: own folder yes, someone else's no
    delete from storage.objects where bucket_id = 'avatars' and name = p_mem;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: owner could not delete their old object (%)', n; end if;
    delete from storage.objects where bucket_id = 'avatars' and name = p_pend;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: member deleted another member object'; end if;
    -- there is no update policy: an object cannot be overwritten in place
    update storage.objects set name = v_mem || '/88888888-8888-4888-8888-888888888888.webp' where bucket_id = 'avatars' and name = p_mem_new;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: member updated an object in place'; end if;
    reset role;

    -- Command (edit_roster) removes another member's object; a plain member cannot (checked above)
    perform set_config('request.jwt.claims', json_build_object('sub', v_cmd, 'role', 'authenticated')::text, true);
    set local role authenticated;
    delete from storage.objects where bucket_id = 'avatars' and name = p_mem_new;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: Command could not delete another member object (%)', n; end if;
    reset role;

    -- Admin deletes the object of a removed member
    perform set_config('request.jwt.claims', json_build_object('sub', v_adm, 'role', 'authenticated')::text, true);
    set local role authenticated;
    delete from storage.objects where bucket_id = 'avatars' and name = p_pend;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: Admin could not delete an object (%)', n; end if;
    reset role;

    -- a retired member reads avatars, deletes their own object (to finish clear_avatar), cannot upload
    set local role postgres;
    perform set_config('request.jwt.claims', '', true);
    insert into storage.objects (bucket_id, name) values ('avatars', p_ret), ('avatars', p_mem);
    perform set_config('storage.allow_delete_query', 'true', true);
    perform set_config('request.jwt.claims', json_build_object('sub', v_ret, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from storage.objects where bucket_id = 'avatars';
    if n < 2 then raise exception 'FAIL: retired member cannot read avatar objects (%)', n; end if;
    begin insert into storage.objects (bucket_id, name) values ('avatars', v_ret || '/99999999-9999-4999-8999-999999999999.webp');
      raise exception 'FAIL: retired member uploaded an avatar';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    delete from storage.objects where bucket_id = 'avatars' and name = p_mem;
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'FAIL: retired member deleted another member object'; end if;
    delete from storage.objects where bucket_id = 'avatars' and name = p_ret;
    get diagnostics n = row_count;
    if n <> 1 then raise exception 'FAIL: retired member could not delete their own object (%)', n; end if;
    reset role;

    -- a removed member can no longer read or upload
    perform set_config('request.jwt.claims', json_build_object('sub', v_mem2, 'role', 'authenticated')::text, true);
    set local role authenticated;
    select count(*) into n from storage.objects where bucket_id = 'avatars';
    if n <> 0 then raise exception 'FAIL: removed member can read avatar objects (%)', n; end if;
    begin insert into storage.objects (bucket_id, name) values ('avatars', p_mem2);
      raise exception 'FAIL: removed member uploaded an avatar';
    exception when others then if sqlerrm like 'FAIL:%' then raise; end if; end;
    reset role;
  end if;

  raise notice 'profile_avatars: ALL PASS';
end;
$$;

rollback;
