-- MVA-212 follow-up (Lord's review, 2026-12-17). 20261217120000_profile_avatars.sql is applied to
-- dev and frozen; this is the change on top of it.
--
-- A retired member stays visible on the roster's Retired list, picture included, but clear_avatar()
-- only let an APPROVED member clear their own. Now a retired member may clear their own picture
-- too (removal only: uploading and replacing, set_own_avatar(), stay approved-only, and the
-- storage insert policy is unchanged). Nobody else's rule changes: another member's picture is
-- still cleared only by edit_roster holders and Admin, and a removed account can do nothing.
--
-- Only the body of clear_avatar() changes; signature, return type, and grants are the same.
-- No table, row, policy or other function is touched.

create or replace function public.clear_avatar(p_profile uuid)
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
  if p_profile = uid
     and not (public.current_user_is_approved() or public.current_user_is_retired()) then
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
