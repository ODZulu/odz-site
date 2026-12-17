-- MVA-212: optional profile pictures. ADDITIVE ONLY: one nullable column, new functions, one new
-- trigger, a new private storage bucket and its policies. No existing row is read or rewritten
-- (the new column is null for everyone), no existing function or policy is replaced.
--
-- Storage layout: bucket `avatars`, object `<profile id>/<uuid>.<jpg|png|webp>`. A replace uploads
-- a NEW object name, repoints profiles.avatar_path, then deletes the old object, so no URL is ever
-- cached against changed bytes and there is no upsert (no storage UPDATE policy at all).
--
-- Who can do what:
--   * read      : approved or retired members (they can already read the roster). Never anon. The
--                 bucket is private, so every read is a short-lived signed URL.
--   * upload    : an approved member, into their own folder only.
--   * delete    : the owner (own folder), or edit_roster / Admin (any folder: removal of another
--                 member's picture, and cleaning up after a soft removal).
--   * replace   : the owner only. Command/Admin can remove but not replace.
-- Capability names are reused (edit_roster, Admin flag); none is added.

------------------------------------------------------------------------------
-- profiles.avatar_path
------------------------------------------------------------------------------

alter table public.profiles add column avatar_path text;

alter table public.profiles add constraint profiles_avatar_path_shape check (
  avatar_path is null
  or avatar_path ~ ('^' || id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$')
);

------------------------------------------------------------------------------
-- set_own_avatar(path): point my profile at an object I just uploaded.
-- Returns the previous path so the client can delete that object (replace leaves no orphan).
------------------------------------------------------------------------------

create function public.set_own_avatar(p_path text)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_old text;
begin
  if uid is null or not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_path is null or p_path !~ ('^' || uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$') then
    raise exception 'invalid_path' using errcode = 'P0001';
  end if;
  select avatar_path into v_old from public.profiles where id = uid for update;
  update public.profiles set avatar_path = p_path where id = uid;
  return v_old;
end;
$$;

------------------------------------------------------------------------------
-- clear_avatar(profile): remove a picture. The owner, edit_roster holders and Admin may call it.
-- Returns the path that was cleared (null if there was none) so the client deletes the object.
------------------------------------------------------------------------------

create function public.clear_avatar(p_profile uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  v_old text;
begin
  if uid is null then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_profile is distinct from uid
     and not (public.has_capability('edit_roster') or public.current_user_is_admin()) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_profile = uid and not public.current_user_is_approved() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  select avatar_path into v_old from public.profiles where id = p_profile for update;
  if not found then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  update public.profiles set avatar_path = null where id = p_profile;
  return v_old;
end;
$$;

revoke all on function public.set_own_avatar(text) from public, anon;
revoke all on function public.clear_avatar(uuid) from public, anon;
grant execute on function public.set_own_avatar(text) to authenticated;
grant execute on function public.clear_avatar(uuid) to authenticated;

------------------------------------------------------------------------------
-- Soft removal hook. remove_member() (MVA-209) is NOT edited. This trigger fires on the same
-- status change and clears avatar_path, so a removed member has no picture on the roster or
-- anywhere else the moment the removal commits. The stored object is deleted through the
-- Storage API (Supabase refuses direct deletes from storage tables, and a SQL delete would leave
-- the file behind): the Remove member panel does that right after the RPC succeeds, using the
-- Admin delete policy below. avatar_removals keeps the path until that has happened.
------------------------------------------------------------------------------

create table public.avatar_removals (
  path text primary key,
  profile_id uuid not null,
  queued_at timestamptz not null default now()
);
alter table public.avatar_removals enable row level security;
-- Admin reads and clears the queue; nobody writes it from the client (the trigger writes it).
create policy avatar_removals_select on public.avatar_removals
  for select to authenticated using (public.current_user_is_admin());
create policy avatar_removals_delete on public.avatar_removals
  for delete to authenticated using (public.current_user_is_admin());
revoke all on public.avatar_removals from anon, authenticated;
grant select, delete on public.avatar_removals to authenticated;

create function public.profiles_avatar_on_removal()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status = 'removed' and old.status <> 'removed' and old.avatar_path is not null then
    insert into public.avatar_removals (path, profile_id) values (old.avatar_path, old.id)
      on conflict (path) do nothing;
    new.avatar_path := null;
  end if;
  return new;
end;
$$;
revoke all on function public.profiles_avatar_on_removal() from public, anon, authenticated;

create trigger profiles_avatar_on_removal
  before update of status on public.profiles
  for each row execute function public.profiles_avatar_on_removal();

------------------------------------------------------------------------------
-- Private storage bucket (only where the storage schema exists: Supabase and the local CLI
-- stack, not the bare-Postgres test harness).
------------------------------------------------------------------------------

do $$
begin
  if to_regclass('storage.buckets') is null or to_regclass('storage.objects') is null then
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('avatars', 'avatars', false, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
  on conflict (id) do update set public = false, file_size_limit = 2097152,
    allowed_mime_types = excluded.allowed_mime_types;

  execute $p$
    create policy avatars_objects_select on storage.objects
      for select to authenticated
      using (
        bucket_id = 'avatars'
        and (public.current_user_is_approved() or public.current_user_is_retired())
      )
  $p$;
  execute $p$
    create policy avatars_objects_insert on storage.objects
      for insert to authenticated
      with check (
        bucket_id = 'avatars'
        and public.current_user_is_approved()
        and name ~ ('^' || (select auth.uid())::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$')
      )
  $p$;
  execute $p$
    create policy avatars_objects_delete on storage.objects
      for delete to authenticated
      using (
        bucket_id = 'avatars'
        and (
          (storage.foldername(name))[1] = (select auth.uid())::text
          or public.has_capability('edit_roster')
          or public.current_user_is_admin()
        )
      )
  $p$;
end;
$$;
