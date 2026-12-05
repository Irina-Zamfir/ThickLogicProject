-- Question bank: hand-written verification questions per relation.
-- Owner: Raisa (verification). Data is loaded from supabase/seeds/question_bank.sql,
-- which is generated from verification/question-bank.json (the master copy).

create type question_level as enum ('culture', 'history', 'recent', 'perspective');

-- What counts as "the same answer" depends on this (rules in verification/src/constants.ts).
create type answer_type as enum ('trait', 'person', 'place', 'thing', 'event', 'phrase', 'topic');

create table questions (
  id            text primary key,                 -- stable id, e.g. 'ro-grandparent-history-01'
  community     text not null default 'romanian',
  relation_type text,                             -- null = works for any relation
  level         question_level not null,
  answer_type   answer_type not null,
  text          text not null,
  active        boolean not null default true,    -- switch off a bad question without deleting it
  created_at    timestamptz not null default now(),

  -- must match RELATION_TYPES in backend-contract.md
  constraint questions_relation_type_check check (
    relation_type is null or relation_type in (
      'mother', 'father', 'sibling', 'grandparent', 'cousin', 'aunt_uncle',
      'partner', 'friend', 'roommate', 'classmate', 'teacher', 'coworker', 'neighbor'
    )
  ),
  constraint questions_text_length_check check (char_length(text) between 10 and 120)
);

create index questions_pool_idx on questions (community, relation_type, level) where active;

-- Only the server (service-role key) reads this table; no public access.
alter table questions enable row level security;

-- All active questions usable for one relation: the relation's own questions
-- plus the ones that work for any relation (relation_type is null).
create or replace function question_pool(p_relation text, p_community text default 'romanian')
returns setof questions
language sql stable
as $$
  select *
  from questions
  where active
    and community = p_community
    and (relation_type = p_relation or relation_type is null)
  order by level, relation_type nulls last, id;
$$;
