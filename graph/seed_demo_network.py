"""Writes the demo network (demo_network.py) to Supabase. Every account's name starts with `demo_`.

    python seed_demo_network.py           wipe old demo rows, then insert a fresh network
    python seed_demo_network.py --reset   only wipe the demo rows

Also writes graph/demo_truth.json (who is really an AI, the village, the bridge, ...) for the
tests. The database itself never knows who is fake: SybilRank has to find out.
"""
from __future__ import annotations

import argparse
import json
import random
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import demo_network
from db import client, fetch_all

PREFIX = "demo_"
NAMESPACE = uuid.UUID("6d1c3f0e-1f4b-4a7e-9a52-7d0c2b5e9a10")  # stable ids across reseeds
INVITES_PER_MEMBER = 5  # web/lib/constants.ts
TRUTH = Path(__file__).with_name("demo_truth.json")


def uid(key: str) -> str:
    return str(uuid.uuid5(NAMESPACE, key))


def chunks(rows: list, n: int = 500):
    for i in range(0, len(rows), n):
        yield rows[i:i + n]


def reset(sb) -> int:
    demo = [u["id"] for u in fetch_all(sb, "users", "id,name") if u["name"].startswith(PREFIX)]
    if not demo:
        return 0
    # flags hold member ids in an array (no foreign key), so remove the demo ones by hand
    for part in chunks(demo, 100):
        sb.table("flags").delete().overlaps("member_ids", part).execute()
    # users cascade to vouches, relations, notifications, trust_events, requests, challenges
    for part in chunks(demo, 100):
        sb.table("users").delete().in_("id", part).execute()
    return len(demo)


def seed(sb, seed_value: int = 42) -> dict:
    net = demo_network.build(seed_value)
    indeg = net.in_degree()
    outdeg = {k: 0 for k in net.nodes}
    for e in net.edges.values():
        outdeg[e["voucher"]] += 1

    users = []
    for i, (k, n) in enumerate(net.nodes.items()):
        users.append({
            "id": uid(k),
            "public_id": f"{n['name'][:3].upper()}-{5000 + i}",
            "name": PREFIX + n["name"],
            "is_root": n["is_root"],
            "status": "member",
            "can_vouch": True,
            "can_add_directly": n["is_root"],
            "invites_left": max(0, INVITES_PER_MEMBER - outdeg[k]),
            "vouch_count": indeg[k],
            "trust_score": 0,
        })
    # Only a root's direct add has no challenge (challenge_id = null). Every other vouch came out of
    # a passed challenge; db.recountVouches relies on this to decide who can drop back to pending.
    challenges, vouches = [], []
    for e in net.edges.values():
        challenge_id = None
        if not net.nodes[e["voucher"]]["is_root"]:
            challenge_id = uid(f"challenge:{e['voucher']}>{e['vouchee']}")
            challenges.append({"id": challenge_id, "kind": "join", "user_a": uid(e["vouchee"]),
                               "user_b": uid(e["voucher"]), "relation_type": e["relation"],
                               "status": "passed", "score": 1.0})
        vouches.append({"voucher_id": uid(e["voucher"]), "vouchee_id": uid(e["vouchee"]),
                        "relation_type": e["relation"], "challenge_id": challenge_id})
    relations = [{"user_id": v["vouchee_id"], "other_user_id": v["voucher_id"],
                  "relation_type": v["relation_type"]} for v in vouches]

    for part in chunks(users):
        sb.table("users").insert(part).execute()
    for part in chunks(challenges):
        sb.table("challenges").insert(part).execute()
    for part in chunks(vouches):
        sb.table("vouches").insert(part).execute()
    for part in chunks(relations):
        sb.table("relations").insert(part).execute()
    activity = demo_activity(net, seed_value)
    for part in chunks(activity):
        sb.table("trust_events").insert(part).execute()
    # bond checks: one row per person, "bond:<outcome>:<other person's id>" (sybilrank.bond_checks_db)
    checks = demo_bond_checks(net, seed_value)
    bond_rows = [{"user_id": uid(x), "delta": 0, "reason": f"bond:{outcome}:{uid(y)}", "created_at": when.isoformat()}
                 for a, b, outcome, when in checks for x, y in ((a, b), (b, a))]
    for part in chunks(bond_rows):
        sb.table("trust_events").insert(part).execute()

    group = lambda g: [uid(k) for k in net.keys(g)]
    fixed_into = lambda g: sorted({uid(e["voucher"]) for e in net.edges.values() if e["fixed"]
                                   and net.nodes[e["vouchee"]]["group"] == g
                                   and net.nodes[e["voucher"]]["group"] != g})
    truth = {
        "roots": group("root"),
        "ring": group("ai"),
        "village": group("village"),
        "hamlet": group("hamlet"),
        "bridge": group("bridge")[0],
        "village_attach": fixed_into("village"),
        "victim": uid("victim"),
        "victim_ai_voucher": next(uid(e["voucher"]) for e in net.edges.values()
                                  if e["vouchee"] == "victim" and net.nodes[e["voucher"]]["group"] == "ai"),
        "names": {uid(k): n["name"] for k, n in net.nodes.items()},
    }
    TRUTH.write_text(json.dumps(truth, indent=1), encoding="utf-8")
    return {"users": len(users), "vouches": len(vouches), "activity": len(activity), "bond_checks": len(checks)}


# Activity on other apps (web/lib/activity.ts): same event names and weights, stored in trust_events
# as "app:<app>:<event>". Gives the demo realistic variety: some people barely use apps, some a lot,
# a few were caught misbehaving. The AI ring farms activity on purpose: it shouldn't save them.
EVENTS = {"active_day": 1, "positive_contribution": 2, "abuse_report_upheld": -10, "spam_detected": -15}
APPS = ["videoapp", "forum", "marketplace"]


def demo_activity(net: demo_network.DemoNetwork, seed_value: int) -> list[dict]:
    rng = random.Random(seed_value + 7)
    now = datetime.now(timezone.utc)
    rows: list[dict] = []

    def add(key: str, event: str, n: int):
        days = rng.sample(range(1, 60), min(n, 59))  # at most one per day per event
        for d in days:
            when = now - timedelta(days=d, minutes=rng.randint(0, 600))
            rows.append({"user_id": uid(key), "delta": EVENTS[event],
                         "reason": f"app:{rng.choice(APPS)}:{event}", "created_at": when.isoformat()})

    for key, n in net.nodes.items():
        group = n["group"]
        if group == "ai":                       # bots farm engagement
            add(key, "active_day", rng.randint(12, 25))
            add(key, "positive_contribution", rng.randint(2, 6))
            continue
        if group in ("village", "hamlet"):      # remote, rarely online
            add(key, "active_day", rng.randint(0, 3))
            continue
        tier = rng.choices(["none", "light", "regular", "heavy"], weights=[15, 35, 30, 20])[0]
        add(key, "active_day", {"none": 0, "light": rng.randint(1, 5), "regular": rng.randint(6, 14),
                                "heavy": rng.randint(15, 30)}[tier])
        if tier in ("regular", "heavy"):
            add(key, "positive_contribution", rng.randint(0, 5))
        if group == "human" and rng.random() < 0.06:   # a few real people behave badly
            add(key, rng.choice(["abuse_report_upheld", "spam_detected"]), 1)
    return rows


def demo_bond_checks(net: demo_network.DemoNetwork, seed_value: int) -> list[tuple]:
    """The demo's bond check history (demo_network.simulate_bond_checks): the hamlet proved its
    bonds over the past year; the village hasn't been checked yet, so it still gets flagged."""
    return demo_network.simulate_bond_checks(net, random.Random(seed_value + 13), bonded=lambda c: c == "hamlet")


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description="Seed or wipe the demo network")
    ap.add_argument("--reset", action="store_true", help="only delete demo_ rows")
    ap.add_argument("--seed", type=int, default=42, help="random seed for the network shape")
    args = ap.parse_args()
    sb = client()
    print(f"deleted {reset(sb)} demo users")
    if not args.reset:
        r = seed(sb, args.seed)
        print(f"inserted {r['users']} users, {r['vouches']} vouches (+ relations), "
              f"{r['activity']} app activity events, {r['bond_checks']} bond checks; truth in {TRUTH.name}")
        # compute trust scores right away (no flags yet), so nobody sits at a meaningless 0
        import sybilrank
        sybilrank.run(no_flags=True)
