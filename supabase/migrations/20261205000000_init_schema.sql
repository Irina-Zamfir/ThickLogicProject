-- Initial schema for the human web of trust.
-- Source of truth: backend-contract.md. Only Irina edits the schema.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Enums
-- ---------------------------------------------------------------------------
create type user_status as enum ('pending', 'member', 'flagged', 'removed');

-- "what the other person is to the newcomer" (the member is my mother)
create type relation_type as enum (
  'mother', 'father', 'sibling', 'grandparent', 'cousin', 'aunt_uncle',
  'partner', 'friend', 'roommate', 'classmate', 'teacher', 'coworker', 'neighbor'
);

create type request_kind as enum ('join', 'reverify');
create type join_request_status as enum ('pending', 'accepted', 'declined', 'expired', 'completed');
create type challenge_status as enum ('waiting', 'running', 'scoring', 'passed', 'failed', 'suspicious');
create type flag_status as enum ('open', 'reverifying', 'confirmed_fake', 'cleared');

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
create table users (
  id               uuid primary key default gen_random_uuid(),
  public_id        text not null unique,              -- e.g. ANA-4821
  auth_user_id     uuid unique references auth.users (id) on delete set null,
  name             text not null,
  community        text not null default 'romanian',
  is_root          boolean not null default false,
  status           user_status not null default 'pending',
  trust_score      double precision not null default 0, -- raw SybilRank, written by Alin
  trust_penalty    double precision not null default 0, -- added by Alin's penalties
  strikes          integer not null default 0,
  can_vouch        boolean not null default false,
  can_add_directly boolean not null default false,
  invites_left     integer not null default 5,          -- INVITES_PER_MEMBER
  vouch_count      integer not null default 0,
  created_at       timestamptz not null default now(),
  constraint public_id_format check (public_id ~ '^[A-Z]{3}-[0-9]{4}$'),
  constraint invites_non_negative check (invites_left >= 0)
);

-- ---------------------------------------------------------------------------
-- relations: one row per confirmed relationship (created with a vouch)
-- ---------------------------------------------------------------------------
create table relations (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references users (id) on delete cascade, -- the newcomer
  other_user_id  uuid not null references users (id) on delete cascade, -- the voucher
  relation_type  relation_type not null,
  created_at     timestamptz not null default now(),
  constraint relation_not_self check (user_id <> other_user_id)
);
create index relations_user_idx on relations (user_id);
create index relations_other_user_idx on relations (other_user_id);

-- ---------------------------------------------------------------------------
-- join_requests
-- ---------------------------------------------------------------------------
create table join_requests (
  id             uuid primary key default gen_random_uuid(),
  kind           request_kind not null default 'join',
  newcomer_id    uuid not null references users (id) on delete cascade,
  member_id      uuid not null references users (id) on delete cascade,
  relation_type  relation_type not null,
  status         join_request_status not null default 'pending',
  created_at     timestamptz not null default now(),
  expires_at     timestamptz not null default now() + interval '24 hours', -- REQUEST_TTL_HOURS
  constraint request_not_self check (newcomer_id <> member_id)
);
create index join_requests_member_status_idx on join_requests (member_id, status);
create index join_requests_newcomer_idx on join_requests (newcomer_id);
-- at most one open (pending/accepted) request between the same two people
create unique index join_requests_one_open_idx
  on join_requests (newcomer_id, member_id)
  where status in ('pending', 'accepted');

-- ---------------------------------------------------------------------------
-- challenges
-- ---------------------------------------------------------------------------
create table challenges (
  id               uuid primary key default gen_random_uuid(),
  join_request_id  uuid references join_requests (id) on delete set null,
  kind             request_kind not null default 'join',
  user_a           uuid not null references users (id) on delete cascade, -- newcomer
  user_b           uuid not null references users (id) on delete cascade, -- member
  relation_type    relation_type not null,
  questions        jsonb not null default '[]'::jsonb,  -- Question[]
  ai_guesses       jsonb not null default '[]'::jsonb,  -- string[5][3], never sent to clients
  status           challenge_status not null default 'waiting',
  user_a_ready_at  timestamptz,
  user_b_ready_at  timestamptz,
  started_at       timestamptz,
  score            double precision,
  result           jsonb,                               -- ScoreResult
  created_at       timestamptz not null default now(),
  constraint challenge_not_self check (user_a <> user_b)
);
create index challenges_user_a_idx on challenges (user_a);
create index challenges_user_b_idx on challenges (user_b);
create index challenges_request_idx on challenges (join_request_id);

-- ---------------------------------------------------------------------------
-- answers: deleted after scoring (privacy)
-- ---------------------------------------------------------------------------
create table answers (
  id            uuid primary key default gen_random_uuid(),
  challenge_id  uuid not null references challenges (id) on delete cascade,
  user_id       uuid not null references users (id) on delete cascade,
  question_id   text not null,
  answers       text[] not null,
  submitted_at  timestamptz not null default now(),
  constraint answers_three_slots check (array_length(answers, 1) = 3),
  constraint answers_one_per_question unique (challenge_id, user_id, question_id)
);

-- ---------------------------------------------------------------------------
-- vouches
-- ---------------------------------------------------------------------------
create table vouches (
  id              uuid primary key default gen_random_uuid(),
  voucher_id      uuid not null references users (id) on delete cascade,
  vouchee_id      uuid not null references users (id) on delete cascade,
  challenge_id    uuid references challenges (id) on delete set null, -- null = root direct add
  relation_type   relation_type not null,
  created_at      timestamptz not null default now(),
  revoked         boolean not null default false,
  revoked_reason  text,
  constraint vouch_not_self check (voucher_id <> vouchee_id)
);
create index vouches_voucher_idx on vouches (voucher_id);
create index vouches_vouchee_idx on vouches (vouchee_id);
-- one active vouch per (voucher, vouchee)
create unique index vouches_one_active_idx
  on vouches (voucher_id, vouchee_id)
  where not revoked;

-- ---------------------------------------------------------------------------
-- flags (Alin's Sybil defense)
-- ---------------------------------------------------------------------------
create table flags (
  id           uuid primary key default gen_random_uuid(),
  member_ids   uuid[] not null default '{}',
  bridge_ids   uuid[] not null default '{}',
  avg_trust    double precision,
  status       flag_status not null default 'open',
  deadline     timestamptz,
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz
);
create index flags_status_idx on flags (status);
create index flags_member_ids_idx on flags using gin (member_ids);

-- ---------------------------------------------------------------------------
-- notifications
-- ---------------------------------------------------------------------------
create table notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  type        text not null,
  payload     jsonb not null default '{}'::jsonb,
  read        boolean not null default false,
  created_at  timestamptz not null default now()
);
create index notifications_user_read_idx on notifications (user_id, read);

-- ---------------------------------------------------------------------------
-- trust_events: audit log of every trust change
-- ---------------------------------------------------------------------------
create table trust_events (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users (id) on delete cascade,
  delta       double precision not null,
  reason      text not null,
  created_at  timestamptz not null default now()
);
create index trust_events_user_idx on trust_events (user_id);

-- ---------------------------------------------------------------------------
-- Displayed trust (0-100%): percentile of max(0, trust_score - trust_penalty)
-- among members. 0 when the effective score is 0 (a fresh newcomer).
-- ---------------------------------------------------------------------------
create view users_with_trust
with (security_invoker = true) as
with eff as (
  select u.*, greatest(0, u.trust_score - u.trust_penalty) as effective_trust
  from users u
),
members as (
  select effective_trust from eff where status = 'member'
)
select
  e.*,
  case
    when e.effective_trust <= 0 then 0
    else round(100.0 * (select count(*) from members m where m.effective_trust <= e.effective_trust)
               / nullif((select count(*) from members), 0))::int
  end as displayed_trust
from eff e;

-- ---------------------------------------------------------------------------
-- Security: only the server (service-role key) touches these tables.
-- RLS on with no policies = the anon/browser key can read nothing.
-- ---------------------------------------------------------------------------
alter table users          enable row level security;
alter table relations      enable row level security;
alter table join_requests  enable row level security;
alter table challenges     enable row level security;
alter table answers        enable row level security;
alter table vouches        enable row level security;
alter table flags          enable row level security;
alter table notifications  enable row level security;
alter table trust_events   enable row level security;
