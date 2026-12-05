-- New relation 'child': the member is the newcomer's son or daughter
-- (relation = what the member is to the newcomer, so a mother joins through her child).

alter type relation_type add value if not exists 'child' after 'aunt_uncle';

alter table questions drop constraint questions_relation_type_check;
alter table questions add constraint questions_relation_type_check check (
  relation_type is null or relation_type in (
    'mother', 'father', 'sibling', 'grandparent', 'cousin', 'aunt_uncle', 'child',
    'partner', 'friend', 'roommate', 'classmate', 'teacher', 'coworker', 'neighbor'
  )
);
