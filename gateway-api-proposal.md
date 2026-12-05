# Proposal: the gateway API (how other apps use our network)

**Status: proposal, not agreed yet.** It changes [backend-contract.md](backend-contract.md), so per the contract Irina, Raisa and Alin approve it together before anyone builds against it. Section 9 lists the exact contract edits; section 10 lists the decisions we need.

## 1. Why
Our network proves someone is human. To be a **gateway**, other apps need to ask us about a user: *is this a real human, and how much should I trust them?* Each app then decides what to allow. Example: a video site lets low-risk users watch freely, limits medium-risk users, and blocks high-risk ones.

This is also the answer to the open question in [project-brief.md](project-brief.md) section 10 ("what does membership give people?"): **access to apps that only want humans.**

## 2. Principles
1. **Apps get a verdict, never the evidence.** An app learns *human yes/no* and a *risk level*. It never sees who vouched for you, your relations, challenge answers, your raw trust score or your place in the graph. Those are the private details the whole system rests on.
2. **The user decides.** An app gets nothing until the user approves it on a consent screen, and the user can disconnect it at any time.
3. **No tracking across apps.** Each app gets a different ID for the same person, so two apps can't compare notes. Pitch line: *"proves you're human without telling anyone who you are."*
4. **Always current.** Risk changes when the network finds fakes. Apps ask again instead of caching, and a removed user stops being human everywhere at once.

## 3. Trust and the risk factor
Two functions in `web/lib/risk.ts`, used by every route that shows trust or risk: `computeTrust(user, activity)` and `computeRisk(user, activity)`.

### Trust (0–100): roots are 100, everyone else has three parts
Trust answers *"how sure are we this is a real, well-behaved human?"*.

**Roots are always 100:** they were vetted in person by people we know are human. (Penalties still show up in their risk.)

Everyone else gets the sum of three parts, each with its own cap, so no single signal can carry someone. The people who vouch for you count most:

| part | range | comes from |
|---|---|---|
| **vouches** | 0–50 | **Who** vouches for you. Each vouch counts by the voucher's own standing: their network score minus penalties, full weight at 0.8 or more (roots always full, removed accounts 0). 8 full-weight vouches give all 50; the 5 required give 31. A fake account vouching for another fake adds almost nothing (about 5–10% of a real vouch). |
| **network** | 0–30 | SybilRank score minus `trust_penalty`. Full 30 at a score of 1.2 (the median member scores 1.0). Fake clusters get almost nothing here, because trust from the roots can't flow into them. |
| **activity** | −30 to +20 | What other apps report about you over the last 90 days (see "Activity" below). Good behaviour raises it slowly; abuse lowers it fast. |

**Joining needs 5 vouches** (`VOUCHES_REQUIRED`, was 3; Alin, 2026-12-05, team to confirm). Every vouch still records the relation (mother, friend, coworker...), which Raisa's questions use; the relation is shown on the network page but does not change the score.

On the demo network: real humans 52–95, the AI ring 22–31 (their vouches are worth 2–8 points because they vouch for each other), roots 100.

**Isolated but real communities (the remote village): human actions seed trust** (Alin, 2026-12-05, decision 8). The village used to score low (4–14) because its vouchers were just as isolated as its members. Now trust doesn't only start at the roots: every human action plants a small extra seed at the person who did it, and SybilRank carries it to the people they're vouched with, then to their whole community, however far it is from the roots. So acting like a human raises your own trust, your vouchers' and your community's.
- **What seeds:** app activity over 90 days (a full seed at 30 points = 10% of one root's trust) and passing re-verification (15 points = half a seed, counted for 180 days).
- **Who may seed (so a bot farm can't seed itself):** members in good standing (above the cutoff on roots alone, can vouch, fewer than 2 strikes), or verified people: those who passed re-verification, and every remaining member of a flag where at least half passed (a verified community). The AI ring farms activity on purpose and still gets no seeds.
- **Mostly real flags don't punish insiders:** members who vouched for a fellow member who didn't re-verify get no strike (outside bridges were already spared).
- **Result on 50 random networks:** before re-verification the ring and the village are still flagged, 50/50. After the village passes, only the ring is flagged: the village scores 0.79–1.04, the ring stays at or below 0.15, and humans at 0.80 or more. If only half the village re-verifies, the other half still clears the cutoff (0.46–0.61): the community lifts them. In the database demo, re-verified villagers end at trust 70–79, risk about 21.
- **Remaining issue:** removing the 2 who didn't re-verify revokes their vouches, so 7 of the 10 who passed drop below 5 vouches to `pending` (human: false, risk 100). That's the membership rule (`recountVouches`, Irina). Decision 8b in section 10.
- **Accepted risk:** an AI cluster that passes re-verification also becomes a verified community. Re-verification is the same bar as joining, so the defense can't do better than that bar.

**Bond checks: relationships proven over time** (Alin, 2026-12-05, decision 9). Now and then, at a random time, two people linked by a vouch get the same short questions about their shared life (Raisa's bank and scoring). If their answers match, that bond passed a check. A remote community whose bonds keep passing counts as human on its own, even with a single link to the main network, and is never flagged.
- **Stored without a schema change:** each outcome goes in `trust_events` for both people as `bond:<passed|failed|suspicious>:<other person's id>` (`recordBondCheck` in `web/lib/bonds.ts`).
- **A bond is confirmed** after 3 passed checks on different days, at least 30 days from the first to the last, with at most 1 failed or suspicious check per 3 passed. Checks count for a year. Only pairs still linked by an active vouch count.
- **Bond-verified:** confirmed bonds with 2 or more people. Bond-verified people may seed even when the roots' trust can't reach them, and they're exempt from flagging. Bonds are worth 5 evidence points each, up to 15 (half a seed, like re-verification).
- **Only for people the roots can't reach:** bonds add seeds only for people below the cutoff on roots alone. Also seeding the well-connected majority raised the median, and with it the cutoff: on 20 demo networks a half re-verified village fell back under it in 18.
- **Result on 50 random networks:** a 12-person hamlet with one link out and a year of checks is never flagged and scores 0.78–1.00, like a typical member. With its bond history ignored it is flagged 50/50. No AI account was ever bond-verified. In the database demo every hamlet member has 8 or more proven bonds. In the 3000-account network, the two villages with proven bonds aren't flagged (one has a single link out); the three not checked yet are.
- **Accepted risk:** one operator running both accounts of a pair could answer both sides consistently. Bond checks make that expensive rather than impossible: every pair needs several checks at random times over at least a month, and a group needs that for most of its links. The overlay still marks these groups as isolated, so an admin can see them.

**Clusters: closing three gaps** (Alin, 2026-12-05, decision 10). Each was found and measured with an attack, and is now a scenario in `tune_offline.py` (all pass 50/50):
- **A proven community could lift an AI ring it vouches in.** Seed trust spread along every vouch: 8 vouches from the hamlet into a 10-account ring took it from 0.24 to 0.46, past the cutoff in 1 of 10 networks. Now seed trust only travels between people who are in good standing or proven (root trust still goes everywhere): the attached ring stays at 0.01 or below and is flagged on its own.
- **Touching groups were judged together.** A ring touching a real village became one flag (a mostly real one, which spares the bridges) and one overlay cluster labelled human by majority. Now low-trust groups are split along community lines (Louvain), and the overlay never puts proven and unproven people in the same outline.
- **A ring could buy its way past SybilRank.** With bought vouches worth 60–120% of its size, a ring clears the cutoff, then seeds itself with farmed activity and scores 1.3, above the typical member. A second detector now flags communities whose unproven members keep almost all their vouches inside (under 15% leading outside): rings that escaped sat at 7–10%, real communities at 23% or more. On the demo networks the most closed-off group of ordinary people is at 29%.
- **Accepted risk:** a real, closed community (a remote monastery, a small sect) with no bond checks yet is flagged by the tight detector and has to re-verify, like the village. Bond checks keep it from being flagged again.

**Why not the old percentile (`displayed_trust`):** a percentile always puts a third of members in the bottom third, and after a reseed (all scores 0) every member landed on the same value. The parts give a real spread and each one can be explained to the user ("ask someone well established to vouch for you" / "take part in apps").

### Risk (0–100) is what apps see
| status | human | risk | apps see status |
|---|---|---|---|
| `member` | true | `100 - trust` + `strikes * RISK_PER_STRIKE` + `RISK_RESTRICTED` if vouching was restricted as a penalty, capped at 100 | `member` |
| `flagged` | true | at least `RISK_FLAGGED_MIN` | `under_review` |
| `pending` | false | 100 | `pending` |
| `removed` | false | 100 | `removed` |

**Bands** (what most apps will actually use): `low` below 45, `medium` 45–69, `high` 70 and up.

**Flagged users stay `human: true` while under review** (Alin, 2026-12-05; Raisa voted for `human: false`, Irina to break the tie). How human we think someone is, is a **percentage, not a switch**: trust starts at 0 for a new account and grows with the network, vouches and activity. A flag is suspicion, not proof, so it shows up in that percentage and in risk (at least 80, status `under_review`), not as a flipped `human`. `human: false` is kept for accounts that are not verified members at all: pending (not enough vouches yet) and removed (failed re-verification). The remote village is the honest case: real people who would otherwise be told "not human" for up to 48h. Apps that want to be strict still can: `under_review` and `risk_band: high` are both in the response. Passing re-verification adds a `reverified` activity event (+15), so honest but thinly connected people can climb out of "high".

### Activity: apps report what happened, the gateway decides what it's worth
Apps send an **event name**, never a number. The gateway owns the weights and a daily cap per event, so no single app can push someone's trust around:

| event | trust | max per day | who can report it |
|---|---|---|---|
| `active_day` | +1 | 1 | apps |
| `positive_contribution` | +2 | 3 | apps |
| `abuse_report_upheld` | −10 | 2 | apps |
| `spam_detected` | −15 | 1 | apps |
| `reverified` | +15 | 1 | gateway only |

Events are stored in the existing `trust_events` table with `reason = "app:<appId>:<event>"`, next to the penalty log, so this needs **no schema change**. A real version would add a per-app weight (new apps count less) and let a user see which app reported what.

Farming activity doesn't help a fake cluster much: an AI ring that maxes out activity (+20) still has almost no network trust, so it stays medium at best and is still found by SybilRank.

Values (tuned on the demo network, `web/lib/risk.ts`):
```ts
export const TRUST_ROOT = 100;
export const TRUST_VOUCHES_MAX = 50;  export const TRUST_VOUCH_WEIGHT_FULL = 8;  export const VOUCHER_FULL_SCORE = 0.8;
export const TRUST_NETWORK_MAX = 30;  export const TRUST_NETWORK_FULL_SCORE = 1.2;
export const TRUST_ACTIVITY_MIN = -30;  export const TRUST_ACTIVITY_MAX = 20;   // ACTIVITY_WINDOW_DAYS = 90
export const RISK_PER_STRIKE = 10;      // each person you vouched for who was removed
export const RISK_RESTRICTED = 15;      // lost vouching rights as a penalty
export const RISK_FLAGGED_MIN = 80;     // floor while under review
export const RISK_BAND_MEDIUM_MIN = 45;
export const RISK_BAND_HIGH_MIN = 70;
```

## 4. The flow (a simplified "Sign in with Google")
```
App                         Our gateway                         User
 │ 1. redirect user ────────▶ /connect?app_id&redirect_uri&scope&state
 │                           │ 2. login (Irina's auth) + consent screen ◀──▶ Allow / Deny
 │ ◀─── 3. redirect_uri?code=…&state=…
 │ 4. POST /api/v1/token (code + app secret, server to server)
 │ ◀─── access_token
 │ 5. GET /api/v1/me (Bearer token), whenever it needs a fresh verdict
 │ ◀─── { sub, human, status, risk, risk_band, name? }
```

### Endpoints
**`GET /connect?app_id&redirect_uri&scope&state`** (page)
- `redirect_uri` must **exactly** match one of the app's registered URIs, otherwise show an error page and **don't redirect** (stops codes being sent to an attacker's site).
- If not logged in, send the user through login and back.
- Shows: *"VideoApp wants to know: that you're human and your risk level"* (+ *"your first name"* if `scope` includes `name`). Buttons: Allow / Deny.

**`POST /api/connect/approve`** `{ appId, redirectUri, scope, state }` (logged-in user)
- Re-check `redirectUri`. Upsert the `app_grants` row (new random `pairwise_id` on first grant).
- Return the redirect URL: `redirectUri?code=<code>&state=<state>`.
- The code is a JWT signed with `GATEWAY_JWT_SECRET`: `{ grant_id, app_id, exp: now + GATEWAY_CODE_TTL_SECONDS }`.

**`POST /api/connect/deny`**: returns `redirectUri?error=access_denied&state=<state>`.

**`POST /api/v1/token`** `{ code, app_id, app_secret, redirect_uri }` (app server only; `redirect_uri` must match the one the code was issued for)
- Check the app secret against `apps.client_secret_hash`, the code signature and expiry, and that `code.app_id = appId` and the grant isn't revoked.
- Return `{ access_token, token_type: "Bearer", expires_in, sub }`. The token is a JWT `{ grant_id, app_id, sub: pairwise_id, scope, exp: now + GATEWAY_TOKEN_TTL_SECONDS }`.

**`GET /api/v1/me`** (Bearer token)
- Verify the JWT, then **load the grant and the user from the database on every call** (so revocation and removal apply immediately, even with a valid token).
- Grant revoked or missing → `401`. Otherwise:
```json
{
  "sub": "pairwise id, different for every app",
  "human": true,
  "status": "member",
  "risk": 18,
  "risk_band": "low",
  "name": "Ana",
  "checked_at": "2026-12-05T14:03:00Z"
}
```
- `name` only if the grant's scopes include `name`. Never: user id, public_id, trust_score, vouchers, relations, flags.
- A removed user still gets `200` with `human: false, status: "removed"`, so the app can react instead of just seeing an error.

**`POST /api/v1/activity`** (app server only) `{ "event": "positive_contribution" }`
- Needs both the user's Bearer token **and** the app's secret (header `x-app-secret`), so a user can't report good things about themselves.
- Only the four app events above; anything else → `400` with the allowed list. Over the daily cap → `200 { accepted: false, delta: 0 }`.

**`GET /api/me/apps`** and **`POST /api/me/apps/:appId/revoke`** (logged-in user): list connected apps and disconnect one. Small, and it makes principle 2 real.

### Scopes
- `human` (always included): `sub`, `human`, `status`, `risk`, `risk_band`, `checked_at`
- `name` (optional): first name

## 5. Schema additions (Irina's migration)
**apps**: id uuid pk, name text, client_secret_hash text, redirect_uris text[], created_at.

**app_grants**: id uuid pk, user_id → users, app_id → apps, scopes text[], pairwise_id uuid unique, revoked bool default false, created_at, revoked_at. Unique: one active grant per (user_id, app_id).

No change to `users`: risk reads the existing `users_with_trust` view.

Secrets in `/web/.env.local`: `GATEWAY_JWT_SECRET` (random 32+ bytes).

Tokens are signed JWTs, so there is no token table. Accepted for the hackathon: a code can be replayed within its 60 seconds (a real version stores codes and makes them single-use, and adds PKCE).

### What is built today without these tables (branch `alin`, a stand-in)
So the flow could be built and tested before the migration, `web/lib/gateway.ts` runs with **no new tables**:
- VideoApp is registered in code (id, name, redirect URI); its secret is `VIDEOAPP_CLIENT_SECRET` in `.env.local`.
- Codes and access tokens are sealed with AES-256-GCM (key derived from `GATEWAY_SECRET`) instead of signed JWTs, so apps can't read what's inside.
- `sub` = HMAC(app id, user id): stable per app, different across apps, no `pairwise_id` column needed.
- `/connect` has a **demo login** (pick an account or type a public ID) in place of Irina's auth; `/api/connect/approve` refuses it in production.
- Missing until the tables exist: grants, revoking an app, `/api/me/apps`.

When `apps` and `app_grants` land, only `gateway.ts` changes; the routes, the consent page and VideoApp stay as they are.

## 6. The demo app: "VideoApp"
**Built** at `/demo/videoapp` (same Next.js project), acting like an outside app. It only talks to us through `/connect`, `/api/v1/token`, `/api/v1/me` and `/api/v1/activity`, exactly as a real app would. Its own server keeps the access token in an httpOnly cookie and checks `state` on the way back.

| what ThickLogic says | what VideoApp allows |
|---|---|
| `low` | everything: watch, comment, upload |
| `medium` | 3 videos, comments read-only, no upload |
| `high` | nothing: "trust grows as more people vouch for you and as you take part in apps" |
| `under_review` | nothing: "your account is being re-verified" |
| `human: false` (pending) | nothing: "finish verifying" |
| `removed` | nothing |

It reports `active_day` when you open it and `positive_contribution` when you post a comment. A "moderator tools (demo)" box reports `abuse_report_upheld` and `spam_detected`, so you can watch risk move live with **Re-check with ThickLogic**. A "What ThickLogic told VideoApp" box shows the raw `/api/v1/me` response, to prove nothing private is sent.

**Demo story addition.** It plugs straight into the Sybil part of the video:
1. An AI-ring account signs into VideoApp and gets in (medium risk: the ring hasn't been caught yet).
2. Run trust → the ring is flagged → refresh VideoApp: **blocked, under review**.
3. Force resolve → the ring is removed → VideoApp: **"Only verified humans can watch."**
4. Meanwhile a real human stays `low` throughout, and the bridge human visibly moves up in risk.

That shows the whole product in one minute: the network finds fakes, and every app that trusts it reacts at once.

## 7. Who builds what
| who | what |
|---|---|
| **Irina** | migration for `apps` and `app_grants`; types; making login redirect back to `/connect` |
| **Alin** | `computeTrust()`/`computeRisk()`, activity (done); `/api/connect/*`, `/api/v1/*` (done, stand-in); switch to real tables, `/api/me/apps*`; tests |
| **Raisa** | restyle the consent screen and VideoApp (both work already, with plain styling) during the frontend phase |

## 8. Alin's plan
**Progress (2026-12-05):** everything below except step 5 is built on branch `alin`, with the gateway on the stand-in from section 5. `npm run test:defense` passes 32/32 checks against Supabase; `web/scripts/demo-story.ps1` plays the demo story. Also built: `/admin/network`, a live view of the graph with each account's risk (green circle = low, amber square = medium, red triangle = high; colours checked for colour-blind readers, shape as a second cue). The defense code now runs on Irina's `db.ts` (the temporary `db-shim.ts` is gone; `getUsers` lives in `defense.ts` until `db.ts` has a bulk read). Waiting on: approval, then the `apps`/`app_grants` tables.

### Now, while the schema isn't on `main` (no database needed)
1. **Demo network + SybilRank in memory.** Build the generator as a function returning a NetworkX graph, run SybilRank on it, and tune the cutoff and step count until the AI ring and the village are flagged and no family is. Export `graph.json`. *This is the biggest risk in the whole defense part, so it goes first.*
2. **`notifications.ts`** against the contract types (with a local copy of the types until Irina's land): `notify`, `renderNotification`, all 14 templates, plus a check that no `{placeholder}` survives.
3. **`computeRisk()`** as a pure function, with unit tests for each row of the table in section 3.
4. **Gateway helpers** (pure): JWT sign/verify for codes and tokens, exact redirect URI matching, app secret hashing.
5. **Get this proposal approved** and the contract updated.

### After Irina's schema lands
6. Wire the seed script and SybilRank to Supabase. Push `notify` and the notification routes to `main`.
7. `defense.ts`: open flag → re-verify → resolve → remove → penalties.
8. Gateway routes from section 4, once `apps` and `app_grants` exist. Seed VideoApp.
9. Admin routes, `test_defense.py`, gateway tests, and a full dry run of the demo story.

### If time runs short, keep these
Seed → run trust → flag → force resolve → remove → notifications → `graph.json`, plus `/api/v1/me` and VideoApp gating on `risk_band`.
Cut first: `/api/me/apps`, the `name` scope, re-verify edge cases.

### Gateway tests
1. A `redirect_uri` that isn't registered is refused, with no redirect.
2. A wrong app secret, an expired code or another app's code is refused at `/api/v1/token`.
3. `/api/v1/me` never returns user id, public_id, trust_score, vouchers or relations.
4. The same user connected to two apps gets two different `sub` values.
5. After the user revokes the app, `/api/v1/me` returns `401` with the old token.
6. A flagged user shows `under_review`, `risk >= 80`, band `high`; a removed user shows `human: false`.
7. More vouches = more trust; app activity raises trust, abuse lowers it; a restricted bridge is `high`.
8. `/api/v1/activity` refuses a missing app secret, refuses `reverified` from an app, and caps each event per day.
9. Demo story: one AI-ring account goes medium → high → `human: false` across seed, flag and resolve.

Checked by hand through HTTP on 2026-12-05: 1, 2, 6 and 8 pass; 3 by reading the response; 4 is true by construction (HMAC per app); 5 waits for `app_grants`; 7 is in `test:defense`.

## 9. Contract edits (to make in the same commit once approved)
- **Constants:** add the `TRUST_*` and `RISK_*` constants from section 3, `ACTIVITY_WINDOW_DAYS = 90`, plus `GATEWAY_CODE_TTL_SECONDS = 60` and `GATEWAY_TOKEN_TTL_SECONDS = 3600`.
- **Displayed trust:** the number users see becomes `computeTrust()` (three parts) instead of the `displayed_trust` percentile in `users_with_trust`. The view can stay; the UI stops using that column.
- **`trust_events`:** document the `app:<appId>:<event>` reasons used for activity.
- **Tables:** add `apps` and `app_grants`.
- **Alin's functions:** add `computeTrust(user, activity)` and `computeRisk(user, activity): { human; status: "member" | "under_review" | "pending" | "removed"; risk; riskBand: "low" | "medium" | "high"; trust; parts }`, and `reportActivity(userId, appId, event)`.
- **New section "Gateway API":** the endpoints from section 4, including `/api/v1/activity`.

## 10. Decisions needed from the team
1. Approve the framing: **we are a human-only gateway for other apps.**
2. Approve the trust model (network + vouches + activity) and the risk bands (section 3), or propose another. This replaces the percentile as the trust number users see.
3. Let apps report activity at all? (Proposed: yes, event names only, gateway-owned weights and daily caps.)
4. Flagged users stay `human: true` with high risk, or become `human: false` while under review? **Raisa: `human: false`. Alin: `human: true`, because human-ness is the trust percentage (starts at 0, grows), not a switch. Code keeps `human: true` until the team decides; Irina to break the tie.**
5. Passing re-verification gives +15 trust (proposed, so the village can recover), or nothing? (Now also half a SybilRank seed for 180 days: see decision 8.)
6. Include the optional `name` scope, or only the anonymous verdict?
7. Product name for the "Sign in with ___" button (the demo says ThickLogic).
8. **5 vouches to join instead of 3** (`VOUCHES_REQUIRED` in `constants.ts`; Irina's join flow and `recountVouches` use it). Changed by Alin; Irina and Raisa to confirm. Related: an isolated but real group (the village) scores high risk until re-verified. **Chosen (Alin): human actions seed SybilRank, and a flag that mostly passed becomes a verified community whose trust spreads to all its members** (section 3). Team to confirm.
   - **8b, open (Irina):** after a mostly-real flag is resolved, revoking the vouches of the few who didn't re-verify drops their neighbours below 5 vouches to `pending` (7 of the 10 villagers who passed). Options: passing re-verification protects from demotion for 30 days (like a root's direct add does in `recountVouches`), or vouches inside a mostly-real community stay counted for those who passed.
9. **Bond checks** (section 3): random-time questions between two linked people; confirmed bonds make an isolated community count as human. **Built (Alin):** scoring, storage in `trust_events`, `recordBondCheck`, demo data and the admin overlay. Team to confirm the thresholds. **Not built, needs owners:**
   - **Raisa:** a `bond` question mix (like join and re-verify) and whether the scoring rules change for repeat checks of the same pair.
   - **Irina:** running a bond check as a challenge (`request_kind` has only `join` and `reverify`; add `bond`, or reuse the challenge flow without a join request), then calling `recordBondCheck` with the outcome.
   - **Alin:** the scheduler that picks a random linked pair at a random time and sends both a notification.
10. **Cluster fixes** (section 3): seed trust only through people in good standing or proven; low-trust groups split by community; a second "tight group" detector (under 15% of vouches leading outside). Built and tested (Alin). Team to confirm `TIGHT_CONDUCTANCE = 0.15`, and that flagging a closed but real community for re-verification is acceptable.
