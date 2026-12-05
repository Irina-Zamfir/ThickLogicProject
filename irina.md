# Irina: database, accounts and the joining flow

**Read [backend-contract.md](backend-contract.md) first.** It holds the tables, constants and the functions the three of us call in each other's code. Background: [project-brief.md](project-brief.md), sections 2 and 4.

## The goal
We're proving **what makes us human**: AI can fake anything on a screen, but not other people who remember you. You build the **way in**: someone asks a person who knows them to vouch, the two answer questions together under a timer, and if they pass, a vouch is recorded. Three vouches make you a member.

Your part is the foundation: Raisa's scoring and Alin's network defense both read and write your tables. **Do step 1 first and push it to `main` as soon as possible** so they aren't blocked.

## What you own
- Supabase project, schema and migrations (you are the only one who edits the schema)
- Users and their IDs, roots, relations, join requests, challenge sessions, answers, vouches
- The API routes for all of the above
- The rules about who can vouch for whom

## What you use from the others
- Raisa: `generateQuestions()` and `scoreChallenge()`. Until they exist, use a stub that returns fixed questions and a `passed` result.
- Alin: `notify()` and `handleChallengeFinished()`. Until they exist, a stub that `console.log`s is fine.

---

## Step 1: Supabase setup and schema (do this first)
1. Create the Supabase project. Share the URL and keys with the team privately (not in git).
2. Create the Next.js app in `/web` (TypeScript, App Router). Add `@supabase/supabase-js`.
3. Write the migrations in `/supabase/migrations` for every table in the contract, including the enums.
   - Indexes: `users.public_id` (unique), `vouches(voucher_id)`, `vouches(vouchee_id)`, `join_requests(member_id, status)`, `notifications(user_id, read)`.
   - Unique constraint: one active vouch per (voucher_id, vouchee_id).
4. Create `/web/lib/supabase.ts` with a **server-only** client that uses the service-role key. API routes use this one. Never send the service key to the browser.
5. Create `/web/lib/constants.ts` and `/web/lib/types.ts` (TypeScript types for each table) exactly as in the contract.
6. Seed script `/supabase/seed.sql` (or `npm run seed`): 3 roots and about 6 members connected by vouches, so the others have data to test with. (Alin builds the big 120-account demo network separately.)
7. Push to `main`. Tell the team.

## Step 2: Users and IDs
1. **public_id generator:** first 3 letters of the name, uppercased, plus 4 random digits (`ANA-4821`). Retry on collision.
2. `POST /api/users` `{ name, community? }` creates a user with status `pending`, trust 0, `can_vouch = false`.
3. `GET /api/users/:publicId` returns name, public_id, status, displayed trust and vouch_count (never another person's private data).
4. **Root direct add:** `POST /api/roots/add` `{ name, relation }`, callable only by a root with `can_add_directly = true`. Creates the user as `member` with `can_vouch = true`, plus a vouch row with `challenge_id = null` and a relation row.
5. **Login (keep it simple):** Supabase Auth email one-time code, linking the auth user to a `users` row. Also add a dev-only header `x-demo-user: <public_id>` that logs in as that user when `NODE_ENV !== "production"`. That makes testing and recording much faster.
6. Write the helper functions from the contract in `/web/lib/db.ts`: `getUser`, `getUserByPublicId`, `updateUser`, `getVouchers`, `getVouchees`, `revokeVouches`, `recountVouches`.
   - `recountVouches(userId)`: count active vouches, save `vouch_count`. If the user is `member` and the count drops below `VOUCHES_REQUIRED`, set status back to `pending` and `can_vouch = false`. Return the new count.

## Step 3: Join requests
`POST /api/join-requests` `{ memberPublicId, relation }` (newcomer is the logged-in user), implemented as `createJoinRequest()`.

**Checks, in this order (return a clear error message for each):**
1. The member exists, has status `member`, `can_vouch = true` and `invites_left > 0`.
2. The newcomer isn't the member.
3. For `kind = "join"`: the newcomer is `pending`. For `kind = "reverify"`: the newcomer is `flagged`, and the member is **not** in the same open flag (`flags.member_ids`), since a fake can't re-verify through another fake.
4. The member hasn't already vouched for this newcomer, and there's no open request between them.
5. `relation` is one of `RELATION_TYPES`.

Then insert the request with `expires_at = now + REQUEST_TTL_HOURS` and call `notify(member, "verification_request", { requestId, newcomerName, relation })`.

Other routes:
- `GET /api/join-requests/incoming`: pending requests for the logged-in member.
- `POST /api/join-requests/:id/decline`: status `declined`, `notify(newcomer, "request_declined")`.
- `POST /api/join-requests/:id/accept`: status `accepted`, then create the challenge (step 4).
- **Expiry:** there are no background workers, so check lazily. Whenever a request is read and `expires_at < now`, set it to `expired` and notify the newcomer once.

## Step 4: Challenge sessions (the hardest part)
**Create** (on accept):
1. Call Raisa's `generateQuestions({ relation, community: newcomer.community, kind })`.
2. Insert the challenge with status `waiting`, the questions and `ai_guesses`.
3. `notify` both people with `challenge_ready`.

**Start:**
- `POST /api/challenges/:id/ready` marks the caller ready.
- When both are ready, set `started_at = now + START_COUNTDOWN_SECONDS` and status `running`, then broadcast `start` with `started_at` on the Supabase Realtime channel `challenge:<id>`.

**Questions are revealed one at a time** so nobody can prepare:
- `GET /api/challenges/:id/current` works out the current index `i = floor((now - started_at) / SECONDS_PER_QUESTION)`.
- It returns only question `i` plus the seconds left. It never returns the full list, and never returns `ai_guesses`.

**Answers:**
- `POST /api/challenges/:id/answers` `{ questionId, answers: [string, string, string] }`.
- Accept only if the caller is user_a or user_b and the question's window is still open (window end + `GRACE_SECONDS`).
- Trim each answer and cap it at 80 characters. Empty slots are allowed (stored as `""`).
- One submission per user per question; resubmitting before the window closes overwrites it.

**Finish** (lazy: check on every answer submit and every `/current` call):
- When both users have answered all 5, or the last window has closed, set status `scoring`. Use a conditional update (`where status = 'running'`) so this only happens once.
- Build `answersA` and `answersB` as `[5][3]`, filling missing questions with `["","",""]`, and call Raisa's `scoreChallenge()`.
- Save `score` and `result`, and set status to the outcome (`passed`/`failed`/`suspicious`).
- **Delete the rows in `answers` for this challenge** (privacy: we keep only the score).
- Broadcast `result` on the channel and `notify` both with `challenge_result`.
- If `kind = "reverify"`: call Alin's `handleChallengeFinished(challenge)` and stop here. Alin handles everything after.

## Step 5: Vouching
For `kind = "join"` and outcome `passed`:
- The member confirms: `POST /api/challenges/:id/confirm`. The member can still refuse, since a pass is evidence, not an obligation.
- On confirm, in one transaction (a Postgres function is the easiest way):
  1. Insert the vouch and the relation row.
  2. Decrement the member's `invites_left`.
  3. Run `recountVouches(newcomer)`.
  4. Mark the join request `completed`.
  5. `notify(newcomer, "vouch_confirmed", { voucherName, vouchCount, required })`.
- If `vouch_count >= VOUCHES_REQUIRED`: set the newcomer to `member` with `can_vouch = true` and `invites_left = INVITES_PER_MEMBER`, then `notify(newcomer, "became_member")`.
- `failed` or `suspicious`: no vouch. The newcomer can try someone else, but **not the same member again for 24h** (stops retrying until lucky).

## Step 6: Status endpoint
`GET /api/me` returns my user row, displayed trust, vouch_count / required, who vouched for me (names and relations), and who I vouched for.

---

## How to test your part
Write these as a script (`npm run test:flow`) using the `x-demo-user` header:
1. Root adds a person directly, and that person is a member.
2. A newcomer gets 3 passed challenges with 3 different members and becomes a member. The 2nd vouch shows `vouch_count = 2` and status still `pending`.
3. A request to a member with `can_vouch = false` is rejected.
4. An answer submitted after its window closes is rejected.
5. `/current` never returns more than one question or any `ai_guesses`.
6. After scoring, there are 0 rows in `answers` for that challenge.
7. Two scoring triggers at the same time score only once.
8. A reverify request to a member in the same flag is rejected.

## Done means
Two browser windows (two `x-demo-user`s) can run a whole join, from request through challenge, score and vouch to member, with Raisa's real functions plugged in, and all 8 tests pass.

## Don't spend time on
Fancy auth, password reset, profile editing, row-level security policies beyond "only the server uses the service key", pagination.
