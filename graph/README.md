# /graph: trust scoring and the demo network (Alin)

## Setup (once)
```bash
cd graph
python -m venv .venv
.venv\Scripts\python -m pip install -r requirements.txt     # Windows
# .venv/bin/python -m pip install -r requirements.txt       # macOS/Linux
```
Put `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` in `graph/.env` (git-ignored).

## Scripts
| command | what it does |
|---|---|
| `python seed_demo_network.py` | wipe `demo_` accounts, insert a fresh demo network (~140 accounts, ~920 vouches, everyone with at least 5), 90 days of app activity, and compute trust (no flags yet) |
| `python seed_demo_network.py --reset` | only wipe the `demo_` accounts (and their flags) |
| `python sybilrank.py` | recompute `trust_score` for everyone, create flags, write `web/public/graph.json` |
| `python sybilrank.py --dry-run` | same, but write nothing |
| `python sybilrank.py --offline` | run on the in-memory demo network, no database |
| `python tune_offline.py 50` | check the flagging rules on 50 random demo networks |
| `python check_db.py` | read-only: which tables exist and their row counts |

The admin routes (`/api/admin/...`) run these for you; see `web/lib/defense.ts`.

## Tuning (sybilrank.py)
- `trust_score` is scaled so the median member scores **1.0**. A penalty of 0.2 = 20% of a typical member's trust.
- `CUTOFF_RATIO = 0.45` (alin.md suggested starting at 0.20). On 50 random networks the AI ring stays below ~0.26, the 2-link village below ~0.35, and real humans above ~0.63: 0.20 missed the village, 0.45 sits in the gap. Since joining needs 5 vouches (denser network, 12-person village) the gap is wider: ring <= 0.15, village <= 0.20, humans >= 0.80 (50/50 networks flag exactly the ring and the village).
- People who passed re-verification aren't flagged again for `REFLAG_COOLDOWN_DAYS = 30`, including those who dropped to `pending` in the cascade; otherwise the village would be flagged on every run.
- **Human evidence seeds** (decision 8 in `gateway-api-proposal.md`): SybilRank runs twice. The first pass, from the roots only, decides who is in good standing. The second adds a small seed at everyone with human evidence:
  - app activity: a full seed is `SEED_SHARE = 0.1` of one root's trust, at `EVIDENCE_FULL = 30` points
  - passing re-verification: `REVERIFY_EVIDENCE = 15`, counted for 180 days

  - confirmed bonds (below): `BOND_EVIDENCE = 5` each, up to `BOND_EVIDENCE_MAX = 15`, only for people below the cutoff on roots alone

  Only people in good standing or verified people may seed. Verified means they passed re-verification, they remain in a flag where at least half passed, or they're bond-verified. The AI ring farms activity and gets no seeds. At `REVERIFY_EVIDENCE = 30` the village jumped to about 1.5, above a typical member, so it was halved.
- **Bond checks** (decision 9): random-time questions between two linked people, stored in `trust_events` as `bond:<outcome>:<other id>`. A bond is confirmed at `BOND_CONFIRM_CHECKS = 3` passed days spanning `BOND_MIN_SPAN_DAYS = 30`, with at most 1 failure per 3 passes, within `BOND_DAYS = 365`, while the vouch is still active. Confirmed bonds with `BOND_MIN_PARTNERS = 2` people make you bond-verified: you may seed and you aren't flagged. Mirrored in `web/lib/bonds.ts`.
- `python tune_offline.py 50` checks four scenarios on 50 random networks:
  - before re-verification: exactly the ring and the village are flagged, not the hamlet (bonds proven)
  - after the village passes: only the ring is flagged
  - only half the village re-verifies: the other half still clears the cutoff
  - control, bond history ignored: the hamlet is flagged too

  All four currently pass 50/50, and no AI account is ever bond-verified.
- `trust_score` is only the **network** part of the trust users and apps see. `web/lib/risk.ts` adds vouches and app activity (see section 3 of `gateway-api-proposal.md`).

## Demo activity (seed_demo_network.py)
App events go into `trust_events` as `app:<app>:<event>` (apps: videoapp, forum, marketplace), spread over the last 90 days:
real humans in none/light/regular/heavy tiers with ~6% getting one upheld report or spam; the AI ring farms activity (it still stays medium, because its network part is near 0); the village and the hamlet have little.

Bond checks (`demo_network.simulate_bond_checks`), over the past year: every link inside the hamlet was checked 3–6 times and nearly all passed; about 1 in 4 links between other real people was checked 1–4 times; about 1 in 3 AI pairs tried 1–3 times and mostly failed or were caught copying. The village hasn't been checked yet, so it still gets flagged and re-verifies. The hamlet (12 people, one link out) is added with its own random generator, so the rest of the demo is unchanged.

## Large test network (large_network.py)
About 3000 accounts with ids only, no names. On `/admin/network`, choose **Test network → Large** to view it.
- Shape: 30 roots, towns of 60–140 people, 5 remote villages and 5 AI rings of 15–80 accounts. Two villages proved their bonds (16 people with 2 links out, 24 with a single link out); three haven't been checked yet.
- Built in memory and scored with the same SybilRank and human evidence seeds, in about 2 s. Nothing is written to Supabase.
- `web/lib/large-network.ts` computes risk with `risk.ts` and lays the network out once. It caches the result in `large_network.view.json`; both generated files are git-ignored.
- The page is read-only for this network. Its "Rebuild" button makes a fresh one.
- Current result: exactly the 5 rings and the 3 unchecked villages are flagged, with every bridge identified and none of the 2662 humans flagged. The two villages with proven bonds aren't flagged.

## demo_truth.json
Written by the seed script (git-ignored): which ids are the AI ring, the village, the hamlet, the bridge, the victim.
The database never knows who is fake; only the tests read this file.
