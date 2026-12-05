# Backend contract (shared by Irina, Raisa and Alin)

This file is the agreement between the three backend parts. **Read it before you start, and don't change it on your own.** If you need a change (a new column, a new function argument), tell the other two, update this file in the same commit, and say so in the group chat.

Per-person instructions: [irina.md](irina.md) · [raisa.md](raisa.md) · [alin.md](alin.md). Background: [project-brief.md](project-brief.md).

## The goal (keep it in mind for every decision)
In 50 years, AI can fake anything a person says or does on a screen. What it can't fake is **other people who remember you**. Our network only lets you in if real people who share your life can prove it by answering questions about it. And if fake accounts sneak in, the network finds them by how they're connected, and the people who let them in pay for it.

Everything we build ends up in a **demo video**: a human pair passes, an AI is rejected, and a fake network gets flagged and removed. Build what that story needs first.

## Stack
| Part | Tech | Folder |
|---|---|---|
| Database, auth, realtime | Supabase (Postgres) | `/supabase/migrations` |
| API + business logic | Next.js API routes, TypeScript | `/web/app/api/...`, `/web/lib/...` |
| Trust graph (SybilRank) | Python 3 + NetworkX + supabase-py | `/graph` |
| LLM calls | Whatever API key the team has, behind one `callLLM()` helper | `/web/lib/llm.ts` |

Secrets go in `/web/.env.local` and `/graph/.env` (never commit them; add both to `.gitignore`).

## Constants (`/web/lib/constants.ts`)
```ts
export const VOUCHES_REQUIRED = 5;         // vouches to become a member (was 3; Alin, 2026-12-05, team to confirm)
export const QUESTIONS_PER_CHALLENGE = 5;
export const ANSWER_SLOTS = 3;
export const SECONDS_PER_QUESTION = 20;
export const GRACE_SECONDS = 2;            // network lag allowance
export const START_COUNTDOWN_SECONDS = 3;
export const REQUEST_TTL_HOURS = 24;       // join request expires after this
export const INVITES_PER_MEMBER = 5;       // max people one member can vouch for
export const REVERIFY_DEADLINE_HOURS = 48; // demo: set to minutes
export const COMMUNITY_DEFAULT = "romanian";
export const RELATION_TYPES = [
  "mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle",
  "partner", "friend", "roommate", "classmate", "teacher", "coworker", "neighbor"
] as const;
export type RelationType = typeof RELATION_TYPES[number];
```
`relation_type` always means **what the other person is to the newcomer** ("the member is my mother").

## Tables (Irina writes the migrations; nobody else edits the schema)

**users**
| column | type | notes |
|---|---|---|
| id | uuid pk | |
| public_id | text unique | short shareable ID, e.g. `ANA-4821` |
| auth_user_id | uuid unique, nullable | Supabase Auth user, linked on login |
| name | text | |
| community | text | default `romanian` |
| is_root | bool | verified in real life by us |
| status | enum `pending` `member` `flagged` `removed` | |
| trust_score | float | raw SybilRank output, written by Alin's script |
| trust_penalty | float | default 0, added by Alin's penalties |
| strikes | int | default 0, vouched for someone later removed |
| can_vouch | bool | false until member; Alin can set false as punishment |
| can_add_directly | bool | roots only; Alin can revoke |
| invites_left | int | default `INVITES_PER_MEMBER` |
| vouch_count | int | active (non-revoked) vouches received |
| created_at | timestamptz | |

**relations**: id, user_id, other_user_id, relation_type, created_at. One row per confirmed relationship (created together with a vouch).

**join_requests**: id, kind enum `join` `reverify`, newcomer_id, member_id, relation_type, status enum `pending` `accepted` `declined` `expired` `completed`, created_at, expires_at.

**challenges**: id, join_request_id, kind (`join`/`reverify`), user_a (newcomer), user_b (member), relation_type, questions jsonb, ai_guesses jsonb, status enum `waiting` `running` `scoring` `passed` `failed` `suspicious`, user_a_ready_at, user_b_ready_at, started_at, score float, result jsonb, created_at.

**answers**: id, challenge_id, user_id, question_id, answers text[3], submitted_at. **Deleted after scoring** (privacy).

**vouches**: id, voucher_id, vouchee_id, challenge_id (null for a root's direct add), relation_type, created_at, revoked bool, revoked_reason text.

**flags**: id, member_ids uuid[], bridge_ids uuid[], avg_trust float, status enum `open` `reverifying` `confirmed_fake` `cleared`, deadline timestamptz, created_at, resolved_at.

**notifications**: id, user_id, type text, payload jsonb, read bool, created_at.

**trust_events**: id, user_id, delta float, reason text, created_at. An audit log of every penalty, so we can show *why* trust went down.

**Displayed trust** (0–100%) = percentile of `max(0, trust_score - trust_penalty)` among members. A newcomer starts at 0% and grows as people vouch for them.

## Functions each person provides

### Irina: `/web/lib/db.ts` and `/web/lib/challenges.ts`
```ts
getUser(id: string): Promise<User | null>
getUserByPublicId(publicId: string): Promise<User | null>
updateUser(id: string, patch: Partial<User>): Promise<User>
getVouchers(userId: string): Promise<Vouch[]>   // active vouches TO this user
getVouchees(userId: string): Promise<Vouch[]>   // active vouches FROM this user
revokeVouches(filter: { voucherId?: string; voucheeId?: string }, reason: string): Promise<Vouch[]>
recountVouches(userId: string): Promise<number> // recompute vouch_count, demote to pending if < VOUCHES_REQUIRED
createJoinRequest(input: { kind: "join" | "reverify"; newcomerId: string; memberPublicId: string; relation: RelationType }): Promise<JoinRequest>
```

### Raisa: `/web/lib/verification/index.ts`
```ts
type Level = "culture" | "history" | "recent" | "perspective";
type Question = { id: string; text: string; level: Level };

generateQuestions(input: { relation: RelationType; community: string; kind: "join" | "reverify" }):
  Promise<{ questions: Question[]; aiGuesses: string[][] }>   // 5 questions, 3 guesses each

type Match = { a: string; b: string; rarity: "common" | "rare"; weight: number };
type QuestionResult = { questionId: string; matches: Match[]; overlap: number;
                        verdict: "fail" | "human" | "suspicious" };
type ScoreResult = { results: QuestionResult[]; score: number;
                     outcome: "passed" | "failed" | "suspicious"; reasons: string[] };

scoreChallenge(input: { questions: Question[]; aiGuesses: string[][]; relation: RelationType;
                        answersA: string[][]; answersB: string[][] }): Promise<ScoreResult>
```

### Alin: `/web/lib/notifications.ts`, `/web/lib/defense.ts`, `/graph/*`
```ts
notify(userId: string, type: NotificationType, payload: object): Promise<void>
handleChallengeFinished(challenge: Challenge): Promise<void>  // Irina calls this for kind === "reverify"
resolveFlag(flagId: string, opts?: { force?: boolean }): Promise<void>
removeUsers(userIds: string[], reason: string): Promise<void>
```
```bash
python graph/sybilrank.py          # recompute trust_score for everyone, create flags
python graph/seed_demo_network.py  # insert ~100 humans + ~20-account AI ring
```

## Notification types (Alin owns the text; others just call `notify`)
| type | sent to | payload | sent by |
|---|---|---|---|
| `verification_request` | member | requestId, newcomerName, relation | Irina |
| `request_declined` | newcomer | requestId, memberName | Irina |
| `request_expired` | newcomer | requestId | Irina |
| `challenge_ready` | both | challengeId | Irina |
| `challenge_result` | both | challengeId, outcome | Irina |
| `vouch_confirmed` | newcomer | voucherName, vouchCount, required | Irina |
| `became_member` | newcomer | | Irina |
| `reverification_required` | flagged user | flagId, deadline | Alin |
| `reverification_passed` | flagged user | | Alin |
| `account_removed` | removed user | reason | Alin |
| `vouchee_removed` | voucher | voucheeName, trustDelta | Alin |
| `vouching_restricted` | voucher | reason | Alin |
| `direct_add_revoked` | root | reason | Alin |
| `vouch_revoked` | user whose voucher was removed | voucherName, vouchCount, required | Alin |

## Git workflow
- Each person works on their own branch (`irina`, `raisa`, `alin`) and merges into `main` through a pull request.
- Pull `main` often. Commit small and often.
- Never commit `.env` files or API keys.
