-- Step 5: the member confirms a passed join challenge, as one transaction:
-- vouch + relation + member's invite - 1 + newcomer recount (+ promotion to member) + request completed.
-- Thresholds come from web/lib/constants.ts (VOUCHES_REQUIRED, INVITES_PER_MEMBER) so they live in one place.
create or replace function confirm_vouch(
  p_challenge_id       uuid,
  p_member_id          uuid,
  p_vouches_required   int,
  p_invites_per_member int
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ch       challenges;
  v_member   users;
  v_newcomer users;
  v_count    int;
  v_became   boolean := false;
begin
  -- lock order: challenge -> member -> newcomer (same everywhere, so no deadlocks)
  select * into v_ch from challenges where id = p_challenge_id for update;
  if not found or v_ch.user_b <> p_member_id then
    raise exception 'NOT_YOUR_CHALLENGE';
  end if;
  if v_ch.kind <> 'join' or v_ch.status <> 'passed' then
    raise exception 'NOT_CONFIRMABLE';   -- only a passed join challenge gives a vouch
  end if;

  select * into v_member from users where id = p_member_id for update;
  if v_member.status <> 'member' or not v_member.can_vouch then
    raise exception 'CANNOT_VOUCH';
  end if;
  if v_member.invites_left <= 0 then
    raise exception 'NO_INVITES_LEFT';
  end if;

  if exists (
    select 1 from vouches
    where voucher_id = p_member_id and vouchee_id = v_ch.user_a and not revoked
  ) then
    raise exception 'ALREADY_VOUCHED';
  end if;

  insert into vouches (voucher_id, vouchee_id, challenge_id, relation_type)
  values (p_member_id, v_ch.user_a, v_ch.id, v_ch.relation_type);

  insert into relations (user_id, other_user_id, relation_type)
  values (v_ch.user_a, p_member_id, v_ch.relation_type);

  update users set invites_left = invites_left - 1 where id = p_member_id;

  -- lock the newcomer, then count: two members confirming at once are counted correctly
  select * into v_newcomer from users where id = v_ch.user_a for update;
  select count(*) into v_count from vouches where vouchee_id = v_ch.user_a and not revoked;

  if v_newcomer.status = 'pending' and v_count >= p_vouches_required then
    update users
       set vouch_count = v_count, status = 'member', can_vouch = true, invites_left = p_invites_per_member
     where id = v_ch.user_a;
    v_became := true;
  else
    update users set vouch_count = v_count where id = v_ch.user_a;
  end if;

  if v_ch.join_request_id is not null then
    update join_requests set status = 'completed' where id = v_ch.join_request_id;
  end if;

  return jsonb_build_object(
    'newcomer_id',   v_ch.user_a,
    'vouch_count',   v_count,
    'became_member', v_became
  );
end;
$$;

revoke all on function confirm_vouch(uuid, uuid, int, int) from public, anon, authenticated;
grant execute on function confirm_vouch(uuid, uuid, int, int) to service_role;

notify pgrst, 'reload schema';
