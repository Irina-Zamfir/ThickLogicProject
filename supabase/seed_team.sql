-- Team accounts for the demo video. Run AFTER seed.sql (it vouches through seed members).
-- Safe to re-run: deletes only its own rows (fixed ids ...0101-0103) first; cascades their
-- vouches, relations, requests and challenges, so it also resets Raisa's demo progress.
--
--   IRI-2026  Irina Zamfir  root     verified in real life, can add people directly
--   ALI-2026  Alin          member   3 vouches: Irina + Dan + Elena (seed)
--   RAI-2026  Raisa         pending  0 vouches: joins live in the video

delete from users where id in (
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000102',
  '00000000-0000-0000-0000-000000000103'
);

insert into users (id, public_id, name, is_root, status, can_vouch, can_add_directly, trust_score) values
  ('00000000-0000-0000-0000-000000000101', 'IRI-2026', 'Irina Zamfir', true,  'member',  true,  true,  1.0),
  ('00000000-0000-0000-0000-000000000102', 'ALI-2026', 'Alin',         false, 'member',  true,  false, 0.7),
  ('00000000-0000-0000-0000-000000000103', 'RAI-2026', 'Raisa',        false, 'pending', false, false, 0);

-- Alin's 3 vouches (relation = what the voucher is to Alin)
with v(voucher, vouchee, rel) as (values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000102', 'classmate'), -- Irina
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000102', 'friend'),    -- Dan (seed)
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000102', 'neighbor')   -- Elena (seed)
),
ins as (
  insert into vouches (voucher_id, vouchee_id, relation_type)
  select voucher::uuid, vouchee::uuid, rel::relation_type from v
  returning voucher_id, vouchee_id, relation_type
)
insert into relations (user_id, other_user_id, relation_type)
select vouchee_id, voucher_id, relation_type from ins;

-- recompute counters for the team and for the seed members who vouched
update users u set
  vouch_count  = (select count(*) from vouches x where x.vouchee_id = u.id and not x.revoked),
  invites_left = greatest(0, 5 - (select count(*) from vouches x where x.voucher_id = u.id))
where u.id in (
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000102',
  '00000000-0000-0000-0000-000000000103',
  '00000000-0000-0000-0000-000000000011',
  '00000000-0000-0000-0000-000000000012'
);
