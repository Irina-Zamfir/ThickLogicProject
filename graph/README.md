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
- People who passed re-verification aren't flagged again for `REFLAG_COOLDOWN_DAYS = 30`; otherwise the village would be flagged on every run.
- `trust_score` is only the **network** part of the trust users and apps see. `web/lib/risk.ts` adds vouches and app activity (see section 3 of `gateway-api-proposal.md`).

## Demo activity (seed_demo_network.py)
App events go into `trust_events` as `app:<app>:<event>` (apps: videoapp, forum, marketplace), spread over the last 90 days:
real humans in none/light/regular/heavy tiers with ~6% getting one upheld report or spam; the AI ring farms activity (it still stays medium, because its network part is near 0); the village has little.

## demo_truth.json
Written by the seed script (git-ignored): which ids are the AI ring, the village, the bridge, the victim.
The database never knows who is fake; only the tests read this file.
