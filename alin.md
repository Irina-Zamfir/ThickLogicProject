# Alin: network defense, penalties and notifications

**Read [backend-contract.md](backend-contract.md) first.** It holds the tables, constants and the functions the three of us call in each other's code. Background: [project-brief.md](project-brief.md), sections 6 and 7.

## The goal
We're proving **what makes us human**: AI can fake anything on a screen, but not other people who remember you. Even with a good test, some fakes will get in, and once in they'll vouch for more fakes. You build what **keeps the network human over time**:
1. **Detect** fake clusters by how they're connected (many links to each other, few to real humans).
2. **Re-verify** before removing, because a real isolated village looks the same.
3. **Remove** the confirmed fakes.
4. **Punish** whoever let them in, so collusion is costly.
5. **Tell everyone** what happened to them, through the notifications.

## What you own
- `notify()` and every notification type (wording included)
- `/graph/sybilrank.py`: trust scoring and flagging
- `/graph/seed_demo_network.py`: the demo network
- `/web/lib/defense.ts`: re-verification, flag resolution, removal, penalties
- The admin routes that trigger these

## What you use from the others
- Irina's tables and helpers: `getVouchers`, `getVouchees`, `revokeVouches`, `recountVouches`, `updateUser`, `createJoinRequest` with `kind: "reverify"`.
- Irina calls your `handleChallengeFinished()` when a re-verify challenge ends.

---

## Step 1: Notifications (do this first: the others call it from day one)
`/web/lib/notifications.ts`:
```ts
type NotificationType = "verification_request" | "request_declined" | "request_expired"
  | "challenge_ready" | "challenge_result" | "vouch_confirmed" | "became_member"
  | "reverification_required" | "reverification_passed" | "account_removed"
  | "vouchee_removed" | "vouching_restricted" | "direct_add_revoked" | "vouch_revoked";

notify(userId: string, type: NotificationType, payload: object): Promise<void>
renderNotification(n: Notification): { title: string; body: string; action?: { label: string; href: string } }
```
- `notify` inserts a row in `notifications`. Supabase Realtime on that table makes it live, so there's nothing else to send.
- `renderNotification` turns type + payload into text. Keep all wording here so the frontend never builds sentences itself. Suggested text:

| type | title | body |
|---|---|---|
| verification_request | "{newcomerName} wants you to vouch for them" | "They say you're their {relation}. Answer 5 questions together to confirm you share a life." |
| request_declined | "Request declined" | "{memberName} didn't accept. Try someone else who knows you." |
| request_expired | "Request expired" | "Your request wasn't answered in time." |
| challenge_ready | "Your challenge is ready" | "Get ready: 5 questions, 20 seconds each, answered separately." |
| challenge_result | "Passed" / "Not passed" | from `outcome` and Raisa's `reasons` |
| vouch_confirmed | "{voucherName} vouched for you" | "{vouchCount} of {required} vouches." |
| became_member | "Welcome. You're human." | "People who remember you vouched for you. You can now vouch for others." |
| reverification_required | "Please re-verify your account" | "Your connections look unusual. Pass a challenge with someone outside your usual circle before {deadline}." |
| reverification_passed | "You're verified again" | "Thanks. Your account is back to normal." |
| account_removed | "Your account was removed" | "It couldn't be re-verified." |
| vouchee_removed | "Someone you vouched for was removed" | "{voucheeName} turned out not to be who they claimed. Your trust went down by {trustDelta}." |
| vouching_restricted | "You can't vouch for new people" | "{reason}" |
| direct_add_revoked | "Direct adding paused" | "Several people you added were removed. You're still verified, but new people must go through vouching." |
| vouch_revoked | "You lost a vouch" | "{voucherName} was removed, so their vouch no longer counts. You have {vouchCount} of {required}." |

- `GET /api/me/notifications` (newest first, max 50) and `POST /api/me/notifications/read`.
- Push to `main` early, even before the rendering is finished.

## Step 2: Demo network (`/graph/seed_demo_network.py`)
Insert into Supabase (users + vouches + relations), all tagged `name` prefix `demo_` so it can be wiped and re-seeded:
- **5 roots.**
- **~100 humans** in realistic clusters: families (4–6 people, densely linked), friend groups, coworkers, a dorm. Many links **between** clusters (cousins in other cities, coworkers who are also friends). Every human has ≥3 vouches.
- **One "remote village"** of ~8 real humans attached by only 2 links. This is the honest hard case: it should get flagged but then **pass re-verification**.
- **An AI ring of ~20 accounts:** densely vouched among themselves, attached to the human network through **one bridge human** who vouched for 2 of them.
- Also a `--reset` flag that deletes all `demo_` rows.

## Step 3: SybilRank (`/graph/sybilrank.py`)
1. Load all users with status `member`, `pending` or `flagged`, and all **active** vouches. Build an **undirected** NetworkX graph (a vouch is a relationship).
2. **Trust propagation** (SybilRank, Cao et al. NSDI 2012):
   - Start: total trust `T = number of nodes`, split equally among roots; everyone else 0.
   - Repeat `k = ceil(log2(n))` times: each node gives its trust **split equally to its neighbours** (`new[v] = sum(old[u] / deg(u) for u in neighbours(v))`).
   - Stopping early matters: walks don't have time to cross the narrow bridge into the fake cluster, so it ends up with very little trust. Don't run it to convergence, because then everything evens out.
   - Final score: `trust[v] / deg(v)` (degree-normalized so popular people aren't automatically trusted).
3. Write `trust_score` back to `users` (batch update).
4. **Flagging:**
   - Rank by `trust_score - trust_penalty`. Candidates are the nodes below a cutoff: start with **trust < 20% of the median member trust**.
   - Take the subgraph of candidates and find connected components with **≥ 3 nodes**. Each is a suspicious cluster. Lone low-trust nodes are usually just newcomers: ignore them.
   - **Bridge** = nodes *outside* the cluster that have an active vouch edge *into* it.
   - Skip clusters that already have an open flag with the same members.
   - Insert a `flags` row (member_ids, bridge_ids, avg_trust, status `open`, `deadline = now + REVERIFY_DEADLINE_HOURS`).
   - Never flag roots.
5. Also write `/web/public/graph.json` (nodes with id, label, type, trust and flagged; edges with `bridge: true` on bridge edges) for the graph visualization later.
6. Print a summary: `N nodes, M flags, cluster sizes, bridge ids`.

**Check:** on the demo network, the AI ring should be flagged, the bridge human identified and the village flagged too. **No** normal family or friend group should be flagged. If one is, adjust the cutoff or the number of steps.

**Bond checks (decision 9 in `gateway-api-proposal.md`):** random-time questions between two linked people prove a relationship over time. Outcomes are stored in `trust_events` as `bond:<passed|failed|suspicious>:<other id>` (`recordBondCheck` in `web/lib/bonds.ts`). People with confirmed bonds to 2+ others are bond-verified: they seed trust and aren't flagged. The demo's hamlet (12 people, one link out, a year of checks) must **not** be flagged. Still to build: the scheduler that picks a random linked pair and notifies both (mine), the `bond` challenge kind (Irina), the `bond` question mix (Raisa).

**Cluster fixes (decision 10):** seed trust travels only between people in good standing or proven, so a proven community can't lift a ring it vouches in. Low-trust components are split by Louvain community, so touching groups get separate flags. A second detector flags tight groups (under 15% of vouches leading outside), which catches rings that bought their way past the cutoff. `tune_offline.py` covers both attacks.

## Step 4: Flag → re-verify (`/web/lib/defense.ts`)
`POST /api/admin/flags/:id/open` (or automatically after sybilrank creates the flag):
1. Set every member of the flag to status `flagged` and `can_vouch = false` (frozen while under review, so a suspected fake can't vouch in new fakes).
2. `notify(each, "reverification_required", { flagId, deadline })`.
3. Flag status `reverifying`.

The flagged user then starts a re-verify through Irina's flow: `createJoinRequest({ kind: "reverify", ... })`. Irina already blocks members of the same flag from vouching for each other.

`handleChallengeFinished(challenge)` (Irina calls it for `kind = "reverify"`):
- `passed` → the user is cleared: status `member`, restore `can_vouch` (unless they're a bridge, see step 6), `notify(user, "reverification_passed")`. **No** new vouch is created; this only clears the flag for that person.
- `failed` / `suspicious` → nothing yet. They can try again until the deadline.
- If every member of the flag has been cleared → flag status `cleared`.

## Step 5: Resolve and remove
`resolveFlag(flagId, { force })` runs when the deadline has passed (lazy check from `/api/admin/flags`, or the admin button with `force: true` for the demo):
1. Members who passed re-verification stay. Everyone else in the flag is **confirmed fake**.
2. If nobody is left → flag `cleared`. Otherwise flag `confirmed_fake`, then `removeUsers(fakeIds, "failed re-verification")`.

`removeUsers(ids, reason)`:
1. Set status `removed`, `can_vouch = false`.
2. `revokeVouches({ voucherId })` and `revokeVouches({ voucheeId })` for each removed user, with the reason.
3. `notify(each, "account_removed", { reason })`.
4. **Cascade:** everyone who had a vouch *from* a removed user (and isn't removed themselves) → `recountVouches(user)`. If they lost a vouch, `notify(user, "vouch_revoked", {...})`. If they drop below 3 vouches, Irina's `recountVouches` sets them back to `pending`, and they need a new vouch from a real member.
5. Apply penalties (step 6).
6. Re-run `sybilrank.py` (the graph changed).

We set status `removed`; we don't delete rows. That keeps the history for the penalties and the audit log, and a removal can be undone if it was a mistake.

## Step 6: Penalties (what makes collusion costly)
For each removed user, look at who vouched for them (vouchers **outside** the removed set):
- `strikes += 1`, `trust_penalty += 0.2` (tune), insert a `trust_events` row, and `notify(voucher, "vouchee_removed", { voucheeName, trustDelta })`.
- **Bridge users** (in `flags.bridge_ids`): `can_vouch = false` right away, `notify(voucher, "vouching_restricted", { reason: "You vouched for accounts that turned out to be fake." })`. They stay human members: they just can't let anyone else in.
- **2+ strikes** (any user): `can_vouch = false`, `notify("vouching_restricted", { reason: "Several people you vouched for were removed." })`.
- **Mostly real flags** (fewer than half removed, e.g. the village): fellow members who vouched for someone who didn't re-verify get no strike. Those people are more likely unreachable than fake.
- **Roots:** never removed or demoted. If **2+ people they added directly** were removed → `can_add_directly = false`, `notify(root, "direct_add_revoked")`.
- Don't send the same restriction notification twice.

## Step 7: Admin routes (for testing and the demo)
Protect them with an `ADMIN_TOKEN` header from `.env.local`.
- `POST /api/admin/trust/run`: runs `sybilrank.py` (child process, locally only; fine for the hackathon).
- `GET /api/admin/flags`: open flags with members, bridges and deadline.
- `POST /api/admin/flags/:id/open`, `POST /api/admin/flags/:id/resolve?force=1` (the response lists every step with names: `steps`, `log`)
- `POST /api/admin/mark-ai { userIds, confirm? }`: the admin marks accounts as AI. It creates and opens a flag (frozen, asked to re-verify), exactly as if SybilRank had found them; with `confirm: true` re-verification is skipped and steps 5–6 run now (removal, revoked vouches, cascade, penalties, SybilRank re-run). Roots, removed accounts and anyone already under review are refused. On `/admin/network`: select a person → "Mark as AI" (optionally with everyone they vouched for) → "What happened" lists the steps.
- `POST /api/admin/demo/reset`: reseeds the demo network.

---

## Next, on the side: the twin, and trust that rises and falls (design, not built)
Status: the simulation is built in `twin/` (see `twin/README.md`). It changed parts of this design; where they differ, `twin/README.md` and `twin/core/` are current. The main changes:
- non-matches cost δ;
- the twin half is a separate test that only flags;
- a partner counts after 3 checks;
- k is per anchor across its whole chain, scaled by the anchor's score;
- independent also means passing checks with other independent people;
- blame fades with a 26-week half-life.

Built in the app today: SybilRank, the two detectors, bond checks. Everything below lives in Alin's files (`graph/`, `web/lib/bonds.ts`, the scheduler) and calls Raisa's `generateQuestions` and `scoreChallenge` unchanged. Every number is a starting guess until the simulation sets it. The hackathon scope above is unchanged.

**Goal:** faking an account should cost about as much as being a real person. Staying fake should mean lying consistently to real people, at random times, for months. Every failure brings down the chain that supported it.

### 1. The twin
Each person has a twin: a small model on their own phone that has learned from their activity on it. Their data never leaves the phone; only whether the twin's guess matched does.

At random times, two linked people (H1, H2) answer the same questions. Each twin predicts its own person's answers before the partner's answers are revealed. Per question, judging H1 (H2 is judged the same way, with T2):

| Case | H1 = H2 (m) | H1 = T1 (p) | Points | Meaning |
|---|---|---|---|---|
| T1 = H1 = H2 | 1 | 1 | α − β ≈ 0 | no signal |
| T1 ≠ H1 ≠ H2 | 0 | 0 | 0 | no signal |
| T1 ≠ H1 = H2 | 1 | 0 | +α | human |
| T1 = H1 ≠ H2 | 0 | 1 | −β | AI |

```
S(H1) = Σ_partners j  Σ_q ( α · w_j · m_qj  −  β · p_q )

α = ln(a / c)    a = how often two real people match      c = how often an AI matches a human
β = ln(d / b)    d = how often the twin predicts an AI     b = how often the twin predicts a real human
τ = ln((1 − miss rate) / false-alarm rate)
```
- S ≥ τ: human. S ≤ −τ: AI. In between: ask again at the next random time (a sequential test). Predictable people simply need a few more checks.
- **Why it works:** to score +α, H1 has to match H2 while beating the best guess anyone can make from H1's online life. That takes knowing something offline about the relationship.
- **A dishonest phone gains nothing.** If the twin lies ("never predicted"), the −β term disappears and S falls back to plain answer comparison. A twin miss is worth 0, never a bonus. Having no twin (web, old phone) doesn't count against anyone.
- **Refinements:**
  - Use the twin's confidence instead of 0/1: a confident twin being wrong is stronger human evidence.
  - H2's twin (on the honest side) removes questions that online data already answers, so only offline questions get asked.

### 2. A match is worth as much as the partner is independently proven (w_j)
Two phones run by one operator can invent a shared story: they match each other and not their twins. No per-question formula can catch this, because both inputs come from the operator. So a match counts only as much as the partner is proven by someone the operator doesn't control:
- `w_j = 1` if partner j is in good standing on roots alone, or proven through a chain from someone who is. Otherwise `w_j = 0`.
- A real hamlet is proven from its one link out: the outsider proves the boundary member, who proves the next, and so on.
- **Limit k:** each independent anchor covers at most k people *through its whole chain*. Per prover wasn't enough, because proven farm accounts would just prove more farm accounts. The budget scales with the anchor's score, so a farm needs real, well-connected accomplices in proportion to its size.
- **Triangle checks:** a third person linked to both and proven independently answers too. A made-up story has to match a real person's memory.
- This replaces today's rule "2 confirmed bonds = bond-verified and exempt from flagging".

### 3. Blame flows back up the chain
```
trust(X) = proof(X) − blame(X)
blame:  a failure of weight f at X adds f · γ^d to everyone d hops up X's proof chain (up to D hops)
```
- **Failures:**
  - landing in your own twin's row (T1 = H1 ≠ H2);
  - repeated non-matches with *independently proven* partners;
  - an upheld app report;
  - being marked as AI.

  Non-matches with unproven partners count for nothing, just as their matches do.
- **Why a fake chain crumbles:** members prove each other in a closed loop, so blame circles inside and adds up. The anchor loses its independent standing, and every proof that came through them disappears at the next run. Real people have many independent links, so blame thins out. It's SybilRank in reverse: trust gets stuck outside a ring, blame gets stuck inside it.
- **Griefers:**
  - The twin row can't be caused by the partner.
  - Non-matches need several different proven partners, and one partner can only do limited damage.
  - Someone who fails with people everyone else passes with loses weight themselves.
- Computed in batches on each SybilRank run, never live, to avoid feedback loops. It extends step 6's one-hop strikes along the whole chain.

### 4. Bringing real people into the mix
The scheduler (random-time bond checks) deliberately includes:
- links across community lines;
- random re-checks of anchor bonds, so an accomplice has to keep a lie up for months;
- triangle checks.

App reports from real users add failure events on top.

### 5. Accounts that change hands
- **Renting:** detected like fraud.
  - The twin's predictions get worse when someone else uses the account.
  - The server sees activity at all hours, volume jumps, new apps, a new device.
  - Daily caps keep a rented account at human speed, which makes renting for volume pointless.
- **Stolen:** handled like Gmail.
  - Alerts on a new device, and sessions tied to the device.
  - Recovery through trusted contacts, who are your confirmed bond partners.
  - **Step-up check:** a new device or an anomaly triggers an immediate check with a proven bond partner, and actions are limited until it passes. A thief gives random answers and is locked out in minutes.
- **Sold:** irredeemable.
  - The first "it was stolen" claim gets recovery through re-verification with real friends. A second claim counts as selling.
  - A new account vouched in by the same friends as a banned one is a strong signal, and those friends have already taken blame.
- **Roots:** always human, but a human can be bought, pressured or hacked.
  - Trust is split across all roots, and the tight-group detector ignores trust.
  - Roots get the same random checks and anomaly detection as everyone else.
  - Root vouches go in an audit log.

### 6. Holes in today's code to fix first
1. Bond checks don't look at account status, and bond-verified people are exempt from both detectors. A ring that answers its own bond checks for 30 days becomes immune. Fixed by w_j (section 2), and by not counting bond checks while either person is flagged.
2. A flagged account can re-verify through someone who sold the ring vouches: `challenges.ts` only refuses partners from the same flag. The partner should have no strikes against that flag and be in good standing on roots alone. This is shared code: **team to confirm**.

### 7. Remaining risks
- Paid humans lying for months: expensive (limit k, blame), not impossible.
- A careful renter at human speed: hard to see, but worth little.
- Real people wrongly flagged: closed communities, few connections, poor memory, no smartphone. Re-verification has to stay easy, and the simulation measures this.
- The LLM that judges matches reads free text. Test whether an answer can give it instructions (Raisa's `sanitizePairs`).

### 8. Build order and starting numbers
1. **Simulation** in `graph/`, with these scenarios:
   - a two-phone farm;
   - a farm with one bought accomplice;
   - the hamlet;
   - an AI answering for a real person;
   - a griefer.

   It sets the numbers below.
2. w_j and the limit k in `sybilrank.py`, replacing the bonded exemption.
3. Blame propagation.
4. The scheduler, with step-up checks and anomaly triggers.
5. The twin on the phone (needs a mobile app), last.

| Number | Start | From |
|---|---|---|
| α | 1.1 | a = 0.6, c = 0.2 (Raisa's human-pair / ai-attempt fixtures) |
| β | 1.0 | b = 0.3, d = 0.8 (guess until a twin exists) |
| τ | 3 | ~5% misses and ~5% false alarms |
| γ | 0.5 | blame halves per hop |
| D | 3 | hops blame travels |
| k | 20 | a 12-person hamlet fits behind one ordinary town anchor (budget scales with score) |
| minimum checks per partner | 3 | as `BOND_CONFIRM_CHECKS` |
| blame half-life | 26 weeks | honest slips fade, a farm keeps adding |

---

## How to test your part
`/graph/test_defense.py` (or a TS script), on a freshly seeded demo network:
1. SybilRank flags the AI ring and identifies the bridge human. No normal family is flagged.
2. The village is flagged; 6 of its 8 people pass re-verification → after resolve, only the 2 who didn't are removed (or everyone passes and the flag is `cleared`).
3. Resolving the AI ring flag: all 20 are `removed`, all their vouches are revoked, the bridge human has `can_vouch = false` and got `vouchee_removed` plus `vouching_restricted`.
4. A human vouched for by one AI account gets `vouch_revoked`, and drops to `pending` if below 3 vouches.
5. A root whose 2 direct adds were removed gets `can_add_directly = false` but stays `member`.
6. Running sybilrank again after removal creates **no** new flag for the same cluster.
7. Every notification type renders with no `{placeholder}` left in the text.

## Done means
From the admin routes alone, you can run the whole demo story: seed → run trust → AI ring flagged with the bridge marked → force resolve → ring removed → bridge restricted → notifications in everyone's inbox → `graph.json` updated.

## Don't spend time on
Email or push notifications (in-app only), a scheduler (lazy checks and admin buttons are fine), perfect cutoffs for large graphs.
