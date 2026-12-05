"""A large synthetic test network (~3000 accounts) for the admin page's "Large" switch.

    python large_network.py [--n 3000] [--seed 7] [--out large_network.json]

No database: the network is built in memory, scored with the same SybilRank + human evidence seeds
as sybilrank.py, and written to a JSON snapshot that web/lib/large-network.ts turns into the page's
view. Accounts have no names, only ids (U-0001). Who is really an AI is printed in the summary
for tuning, never written to the snapshot: the page has to see it the way SybilRank does.

Shape: 30 roots; towns of 60-140 people (families everyone-knows-everyone, plus friends and
coworkers in town, plus a few links to other towns); 5 remote villages; 5 AI rings (15-80
accounts) each attached through 1-3 bridge humans, one of which also bought 30 vouches from real
people; and a 12-account ring vouched in by members of a proven village.

Bond checks (sybilrank.py, decision 9): a year of history. Two villages proved their bonds (the
16-person one, 2 links out, and a 24-person one with a single link out): they count as human on
their own and aren't flagged. The other three haven't been checked yet, so they're flagged and
would have to re-verify. Some AI pairs tried and mostly failed.
"""
from __future__ import annotations

import argparse
import json
import random
from collections import deque
from pathlib import Path

from demo_network import CROSS_REL, FAMILY_REL, MIN_VOUCHES, ROOT_REL, DemoNetwork, _dense, simulate_bond_checks
from sybilrank import bond_confirmed, bond_evidence, bond_pairs, build_graph, detect, evidence_seeds, sybilrank

OUT = Path(__file__).with_name("large_network.json")
ROOTS = 30
# (size, bought vouches, vouched in by). Two attacks on top of the plain rings:
# - the 25-ring bought 30 vouches from real people: enough to clear SybilRank's cutoff, so only the
#   tight-group detector (few links out) can catch it
# - a 12-ring is vouched in by 6 members of the proven 24-person village (village4): it must not
#   borrow the village's proof, in the scores or in the overlay
RINGS = [(15, 0, None), (25, 30, None), (40, 0, None), (60, 0, None), (80, 0, None), (12, 0, "village4")]
# (size, links out, bonds proven). n people need n*5 - links inner vouches: below 12 that's more than n(n-1)/2 pairs
VILLAGES = [(12, 2, False), (13, 2, False), (14, 2, False), (16, 2, True), (24, 1, True)]
MIN_RELATIONSHIPS = 2 * MIN_VOUCHES + 2


def build_large(n: int = 3000, seed: int = 7) -> DemoNetwork:
    rng = random.Random(seed)
    net = DemoNetwork()
    counter = iter(range(1, 10**6))

    def node(group: str, cluster: str, is_root: bool = False) -> str:
        k = f"U-{next(counter):04d}"
        net.add_node(k, k, group, cluster, is_root)
        return k

    roots = [node("root", "roots", True) for _ in range(ROOTS)]
    special = sum(size for size, _, _ in RINGS) + sum(size for size, _, _ in VILLAGES)
    humans_target = n - ROOTS - special

    # --- towns
    towns: list[list[str]] = []
    made = 0
    while made < humans_target:
        size = min(rng.randint(60, 140), humans_target - made)
        if size < 20 and towns:              # remainder: fold into the last town
            members = [node("human", f"town{len(towns) - 1}") for _ in range(size)]
            towns[-1].extend(members)
        else:
            members = [node("human", f"town{len(towns)}") for _ in range(size)]
            towns.append(members)
        made += size
        i = 0
        while i < len(members):             # families
            fam = members[i:i + rng.randint(4, 6)]
            _dense(net, rng, fam, 1.0, FAMILY_REL)
            i += len(fam)
        for h in members:                   # friends and coworkers in town
            for _ in range(rng.randint(3, 5)):
                net.add_edge(h, rng.choice(members), rng.choice(["friend", "coworker", "neighbor", "classmate"]))
    mainland = [h for t in towns for h in t]
    town_of = {h: ti for ti, t in enumerate(towns) for h in t}
    for h in mainland:                      # a few links to other towns
        for _ in range(rng.choice([1, 1, 2, 2, 3])):
            other = rng.choice(mainland)
            if town_of[other] != town_of[h]:
                net.add_edge(h, other, rng.choice(CROSS_REL))
    degree = {k: 0 for k in net.nodes}
    for e in net.edges:
        for k in e:
            degree[k] += 1
    for h in mainland:                      # slack so everyone can get MIN_VOUCHES
        town = towns[town_of[h]]
        while degree[h] < MIN_RELATIONSHIPS:
            other = rng.choice(town)
            if other != h and frozenset((h, other)) not in net.edges:
                net.add_edge(h, other, rng.choice(["friend", "neighbor", "coworker"]))
                degree[h] += 1
                degree[other] += 1

    # --- roots: real people spread over many towns
    for r in roots:
        for h in rng.sample(mainland, 25):
            net.add_edge(r, h, rng.choice(ROOT_REL), voucher=r)

    # --- remote villages: real, dense inside, 1-2 links out
    for vi, (size, links, _) in enumerate(VILLAGES):
        village = [node("village", f"village{vi}") for _ in range(size)]
        _dense(net, rng, village, 1.0, ["neighbor", "cousin", "sibling", "grandparent"])
        for i, a in enumerate(rng.sample(mainland, links)):
            net.add_edge(a, village[i], ("cousin", "friend")[i], voucher=a)

    # --- AI rings: dense inside, let in by 1-3 bridge humans (or by members of a village)
    for ri, (size, bought, host) in enumerate(RINGS):
        ring = [node("ai", f"ring{ri}") for _ in range(size)]
        _dense(net, rng, ring, min(0.9, (MIN_RELATIONSHIPS + 2) / (size - 1)), ["friend", "coworker", "classmate", "cousin"])
        if host:
            insiders = [k for k, n in net.nodes.items() if n["cluster"] == host]
            for i, member in enumerate(rng.sample(insiders, 6)):
                net.add_edge(member, ring[i % size], "friend", voucher=member)
            continue
        for bridge in rng.sample(mainland, rng.randint(1, 3)):
            net.nodes[bridge]["group"] = "bridge"
            for target in rng.sample(ring, 2):
                net.add_edge(bridge, target, "friend", voucher=bridge)
        for seller in rng.sample(mainland, bought):  # real people who sold one vouch each
            if net.nodes[seller]["group"] == "human":
                net.nodes[seller]["group"] = "bridge"
            net.add_edge(seller, rng.choice(ring), "friend", voucher=seller)

    _orient_fast(net, rng)
    return net


def _orient_fast(net: DemoNetwork, rng: random.Random) -> None:
    """Same rule as demo_network._orient (every non-root gets MIN_VOUCHES incoming vouches by
    reversing paths of flippable vouches), with incremental in-degrees so 3000 nodes stay quick."""
    for e in net.edges.values():
        if not e["fixed"] and rng.random() < 0.5:
            e["voucher"], e["vouchee"] = e["vouchee"], e["voucher"]
        if not e["fixed"] and net.nodes[e["vouchee"]]["is_root"]:
            e["voucher"], e["vouchee"] = e["vouchee"], e["voucher"]
    out_edges: dict[str, list[dict]] = {k: [] for k in net.nodes}
    for e in net.edges.values():
        out_edges[e["voucher"]].append(e)
        out_edges[e["vouchee"]].append(e)
    indeg = net.in_degree()

    def augment(k: str) -> bool:
        prev: dict[str, dict] = {}
        queue, seen = deque([k]), {k}
        while queue:
            x = queue.popleft()
            for e in out_edges[x]:
                y = e["vouchee"]
                if e["fixed"] or e["voucher"] != x or y in seen or net.nodes[y]["is_root"]:
                    continue
                prev[y] = e
                seen.add(y)
                if indeg[y] > MIN_VOUCHES:
                    indeg[y] -= 1
                    indeg[k] += 1
                    while y != k:
                        e = prev[y]
                        e["voucher"], e["vouchee"] = y, e["voucher"]
                        y = e["vouchee"]
                    return True
                queue.append(y)
        return False

    for k in [k for k in net.nodes if not net.nodes[k]["is_root"]]:
        while indeg[k] < MIN_VOUCHES and augment(k):
            pass
    bad = [k for k, d in net.in_degree().items() if d < MIN_VOUCHES and not net.nodes[k]["is_root"]]
    if bad:
        raise RuntimeError(f"{len(bad)} accounts have fewer than {MIN_VOUCHES} vouches")


def activity(net: DemoNetwork, rng: random.Random) -> dict[str, float]:
    """App activity points over 90 days (same scale as the demo's events): bots farm it."""
    out = {}
    for k, n in net.nodes.items():
        if n["group"] == "ai":
            out[k] = rng.randint(12, 25) + 2 * rng.randint(2, 6)
        elif n["group"] == "village":
            out[k] = rng.randint(0, 3)
        else:
            tier = rng.choices([0, 3, 10, 22], weights=[15, 35, 30, 20])[0]
            out[k] = tier + (2 * rng.randint(0, 5) if tier >= 10 else 0) - (12 if rng.random() < 0.06 else 0)
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--n", type=int, default=3000)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", type=Path, default=OUT)
    args = ap.parse_args()

    rng = random.Random(args.seed + 1)
    net = build_large(args.n, args.seed)
    act = activity(net, rng)
    users = [{"id": k, "name": k, "status": "member", "is_root": n["is_root"], "trust_penalty": 0,
              "strikes": 0, "can_vouch": True} for k, n in net.nodes.items()]
    vouches = [{"voucher_id": e["voucher"], "vouchee_id": e["vouchee"], "relation": e["relation"]}
               for e in net.edges.values()]
    g = build_graph(users, vouches)
    roots = [k for k, n in net.nodes.items() if n["is_root"]]
    proven = {f"village{vi}" for vi, (_, _, bonds) in enumerate(VILLAGES) if bonds}
    pairs = bond_pairs(simulate_bond_checks(net, random.Random(args.seed + 2), bonded=lambda c: c in proven))
    bond_ev, bonded, confirmed = bond_evidence(g, pairs)
    seeds, network = evidence_seeds(g, roots, act, verified=bonded, bonds=bond_ev)
    score = sybilrank(g, roots, seeds=seeds, seed_nodes=network)
    clusters, cutoff = detect(g, score, vouches, exempt=bonded, proven=bonded)

    snapshot = {
        "seed": args.seed, "cutoff": cutoff,
        "users": [{**u, "trust_score": round(score.get(u["id"], 0.0), 4), "activity": act[u["id"]]} for u in users],
        "vouches": vouches,
        "flags": [{"member_ids": c["member_ids"], "bridge_ids": c["bridge_ids"], "avg_trust": round(c["avg_trust"], 4),
                   "reason": c["reason"]} for c in clusters],
        # per checked pair: passed / failed check days and whether the bond is confirmed
        "bonds": [{"a": a, "b": b, "passed": s["passed"], "failed": s["failed"], "confirmed": bond_confirmed(s)}
                  for (a, b), s in ((sorted(p), s) for p, s in pairs.items())],
    }
    args.out.write_text(json.dumps(snapshot, separators=(",", ":")), encoding="utf-8")

    # summary for tuning (the truth stays here, not in the snapshot)
    group = lambda k: net.nodes[k]["group"]
    counts: dict[str, int] = {}
    for n in net.nodes.values():
        counts[n["group"]] = counts.get(n["group"], 0) + 1
    print(f"{len(net.nodes)} accounts, {len(vouches)} vouches, groups {counts}, cutoff {cutoff:.3f}")
    by_cluster: dict[str, list[str]] = {}
    for k, n in net.nodes.items():
        by_cluster.setdefault(n["cluster"], []).append(k)
    print(f"bond checks: {len(pairs)} pairs checked, {len(confirmed)} bonds confirmed, {len(bonded)} bond-verified "
          f"({sum(1 for v in bonded if group(v) == 'ai')} AI)")
    for vi, (size, links, bonds) in enumerate(VILLAGES):
        members = by_cluster[f"village{vi}"]
        print(f"  village{vi} ({size}, {links} link{'s' if links > 1 else ''} out, bonds {'proven' if bonds else 'not checked'}): "
              f"{sum(1 for m in members if m in bonded)} bond-verified, min score {min(score[m] for m in members):.2f}")
    for i, c in enumerate(clusters, 1):
        kinds: dict[str, int] = {}
        for m in c["member_ids"]:
            kinds[net.nodes[m]["cluster"] if group(m) in ("ai", "village") else group(m)] = kinds.get(
                net.nodes[m]["cluster"] if group(m) in ("ai", "village") else group(m), 0) + 1
        print(f"  flag {i} ({c['reason']}): {len(c['member_ids'])} accounts {kinds}, bridges {[group(b) for b in c['bridge_ids']]}")
    print(f"wrote {args.out}")
    print("RESULT " + json.dumps({"accounts": len(net.nodes), "vouches": len(vouches), "flags": len(clusters)}))


if __name__ == "__main__":
    main()
