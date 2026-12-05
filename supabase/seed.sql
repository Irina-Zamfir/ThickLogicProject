-- Small test network: 3 roots, 6 members (3 vouches each), 2 pending newcomers.
-- Safe to re-run: it deletes only its own rows (fixed ids) first.
-- Alin's big demo network (~120 accounts) is seeded separately by graph/seed_demo_network.py.

delete from users where id::text like '00000000-0000-0000-0000-0000000000%';

insert into users (id, public_id, name, is_root, status, can_vouch, can_add_directly, trust_score) values
  -- roots: verified in real life
  ('00000000-0000-0000-0000-000000000001', 'ANA-1001', 'Ana Popescu',      true,  'member',  true,  true,  1.0),
  ('00000000-0000-0000-0000-000000000002', 'BOG-1002', 'Bogdan Ionescu',   true,  'member',  true,  true,  1.0),
  ('00000000-0000-0000-0000-000000000003', 'CRI-1003', 'Cristina Dumitru', true,  'member',  true,  true,  1.0),
  -- members
  ('00000000-0000-0000-0000-000000000011', 'DAN-2001', 'Dan Stoica',       false, 'member',  true,  false, 0.8),
  ('00000000-0000-0000-0000-000000000012', 'ELE-2002', 'Elena Marin',      false, 'member',  true,  false, 0.8),
  ('00000000-0000-0000-0000-000000000013', 'FLO-2003', 'Florin Constantin',false, 'member',  true,  false, 0.8),
  ('00000000-0000-0000-0000-000000000014', 'GAB-2004', 'Gabriela Neagu',   false, 'member',  true,  false, 0.6),
  ('00000000-0000-0000-0000-000000000015', 'HOR-2005', 'Horia Lazar',      false, 'member',  true,  false, 0.6),
  ('00000000-0000-0000-0000-000000000016', 'IOA-2006', 'Ioana Rusu',       false, 'member',  true,  false, 0.6),
  -- pending newcomers
  ('00000000-0000-0000-0000-000000000021', 'MAR-3001', 'Maria Georgescu',  false, 'pending', false, false, 0.1),
  ('00000000-0000-0000-0000-000000000022', 'RAD-3002', 'Radu Munteanu',    false, 'pending', false, false, 0);

-- (voucher, vouchee, relation = what the voucher is to the vouchee)
with v(voucher, vouchee, rel) as (values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000011', 'aunt_uncle'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000011', 'coworker'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000011', 'neighbor'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000012', 'friend'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000012', 'teacher'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000012', 'cousin'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000013', 'neighbor'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000013', 'sibling'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000013', 'coworker'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000000014', 'mother'),
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000014', 'friend'),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000014', 'roommate'),
  ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000015', 'father'),
  ('00000000-0000-0000-0000-000000000012', '00000000-0000-0000-0000-000000000015', 'classmate'),
  ('00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000015', 'friend'),
  ('00000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-000000000016', 'grandparent'),
  ('00000000-0000-0000-0000-000000000011', '00000000-0000-0000-0000-000000000016', 'partner'),
  ('00000000-0000-0000-0000-000000000013', '00000000-0000-0000-0000-000000000016', 'coworker'),
  ('00000000-0000-0000-0000-000000000014', '00000000-0000-0000-0000-000000000021', 'sibling')
),
ins as (
  insert into vouches (voucher_id, vouchee_id, relation_type)
  select voucher::uuid, vouchee::uuid, rel::relation_type from v
  returning voucher_id, vouchee_id, relation_type
)
insert into relations (user_id, other_user_id, relation_type)
select vouchee_id, voucher_id, relation_type from ins;

-- derive counters from the vouches
update users u set
  vouch_count  = (select count(*) from vouches x where x.vouchee_id = u.id and not x.revoked),
  invites_left = 5 - (select count(*) from vouches x where x.voucher_id = u.id)
where u.id::text like '00000000-0000-0000-0000-0000000000%';
