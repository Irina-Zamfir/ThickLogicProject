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

## 3. The risk factor
One function, `computeRisk(user)`, used by every route that shows risk.

**Input:** a row of Irina's `users_with_trust` view, which already computes `displayed_trust` (0–100, the percentile of `max(0, trust_score - trust_penalty)` among members). No schema change needed for risk.

**Output:**
| status | human | risk | apps see status |
|---|---|---|---|
| `member` | true | `(100 - displayed_trust) * RISK_RANK_WEIGHT` + `strikes * RISK_PER_STRIKE` + `RISK_RESTRICTED` if `can_vouch = false`, capped at 100 | `member` |
| `flagged` | true | at least `RISK_FLAGGED_MIN` | `under_review` |
| `pending` | false | 100 | `pending` |
| `removed` | false | 100 | `removed` |

**Bands** (what most apps will actually use): `low` below `RISK_BAND_MEDIUM_MIN`, `medium` up to `RISK_BAND_HIGH_MIN`, `high` from there.

**Why not just `100 - displayed_trust`:** a percentile always puts a third of members in the bottom third, so a third of real humans would be "high risk" forever. With `RISK_RANK_WEIGHT = 0.4`, rank alone can push a member at most to 40: only the bottom ~15% of members read "medium", and nobody reads "high" from rank alone. Only **evidence** pushes someone into high: being flagged, strikes for vouching for fakes, or a vouching restriction. (0.6 was tried first: on the demo network ~40% of real humans showed as medium, which made the colour meaningless.)

**Why flagged users stay `human: true`:** a flag means "suspicious, re-verifying", not "AI". The remote village is the honest case. Their risk goes high so apps can be careful for the 48h review, but we don't declare them non-human until they fail.

Starting values (tune on the demo network):
```ts
export const RISK_RANK_WEIGHT = 0.4;     // member rank contributes at most 40
export const RISK_PER_STRIKE = 15;       // each person you vouched for who was removed
export const RISK_RESTRICTED = 20;       // lost vouching rights as a penalty
export const RISK_FLAGGED_MIN = 80;      // floor while under review
export const RISK_BAND_MEDIUM_MIN = 34;
export const RISK_BAND_HIGH_MIN = 67;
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

**`POST /api/v1/token`** `{ code, appId, appSecret }` (app server only)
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

## 6. The demo app: "VideoApp"
A small page in the same Next.js project (`/web/app/demo/videoapp`) that acts like an outside app. It only talks to us through `/connect`, `/api/v1/token` and `/api/v1/me`, exactly as a real app would.
- Button: **"Sign in with ThickLogic"** (name to be decided).
- `low` → plays the video.
- `medium` → plays, but "comments are limited until your trust grows".
- `high` / `under_review` → "We can't let you watch yet. Your account is being re-verified."
- `human: false` → "Only verified humans can watch."
- Registered by a seed script (`/web/scripts/seed-demo-app.ts`) with a fixed `app_id`, secret from `.env.local`, and redirect URI `http://localhost:3000/demo/videoapp/callback`.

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
| **Alin** | `computeRisk()` (done, `web/lib/risk.ts`); `/api/connect/*`, `/api/v1/token`, `/api/v1/me`, `/api/me/apps*`; JWT helpers; demo app seed; tests |
| **Raisa** | the consent screen and the VideoApp page, during the frontend phase |

## 8. Alin's plan
**Progress (2026-12-05):** steps 1, 2, 3, 6, 7 and 9 below are built and tested on branch `alin` (`npm run test:defense`: 30/30 checks pass against Supabase; `web/scripts/demo-story.ps1` plays the demo story through the admin routes). Step 4 and 8 (the gateway routes) wait for this proposal to be approved and for the `apps`/`app_grants` tables.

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
7. A member with no strikes is never `high` from rank alone.
8. Demo story: one AI-ring account goes medium → high → `human: false` across seed, flag and resolve.

## 9. Contract edits (to make in the same commit once approved)
- **Constants:** add the six `RISK_*` constants from section 3, plus `GATEWAY_CODE_TTL_SECONDS = 60` and `GATEWAY_TOKEN_TTL_SECONDS = 3600`.
- **Tables:** add `apps` and `app_grants`.
- **Alin's functions:** add `computeRisk(user: User): { human: boolean; status: "member" | "under_review" | "pending" | "removed"; risk: number; riskBand: "low" | "medium" | "high" }`.
- **New section "Gateway API":** the endpoints from section 4.

## 10. Decisions needed from the team
1. Approve the framing: **we are a human-only gateway for other apps.**
2. Approve the risk formula and bands (section 3), or propose another. The key point to agree on: rank alone can't make a member high-risk.
3. Flagged users stay `human: true` with high risk (proposed), or become `human: false` while under review?
4. Include the optional `name` scope, or only the anonymous verdict?
5. Product name for the "Sign in with ___" button.
