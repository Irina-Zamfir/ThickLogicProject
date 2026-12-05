-- Root direct add, as one transaction: new member + vouch + relation + root's invite.
create or replace function root_add_member(
  p_root_id   uuid,
  p_public_id text,
  p_name      text,
  p_community text,
  p_relation  relation_type   -- what the root is to the new person
) returns users
language plpgsql
security definer
set search_path = public
as $$
declare
  v_root users;
  v_new  users;
begin
  -- lock the root row so two parallel adds can't both use the last invite
  select * into v_root from users where id = p_root_id for update;
  if not found or not v_root.is_root or not v_root.can_add_directly or v_root.status <> 'member' then
    raise exception 'NOT_ALLOWED_TO_ADD';
  end if;
  if v_root.invites_left <= 0 then
    raise exception 'NO_INVITES_LEFT';
  end if;

  insert into users (public_id, name, community, status, can_vouch, vouch_count)
  values (p_public_id, p_name, p_community, 'member', true, 1)
  returning * into v_new;

  insert into vouches (voucher_id, vouchee_id, challenge_id, relation_type)
  values (p_root_id, v_new.id, null, p_relation);   -- null challenge = direct add

  insert into relations (user_id, other_user_id, relation_type)
  values (v_new.id, p_root_id, p_relation);

  update users set invites_left = invites_left - 1 where id = p_root_id;

  return v_new;
end;
$$;

-- only the server (service-role key) may call it
revoke all on function root_add_member(uuid, text, text, text, relation_type) from public, anon, authenticated;
grant execute on function root_add_member(uuid, text, text, text, relation_type) to service_role;

-- make the API see the new function right away
notify pgrst, 'reload schema';