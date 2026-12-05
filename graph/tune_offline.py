"""Checks the flagging rules on many random demo networks (no database), with human evidence seeds.

    python tune_offline.py [N]

Scenarios per network, all with the demo's app activity (the AI ring farms it on purpose) and its
bond check history (the hamlet proved its bonds; the ring tried and failed):
  before:  nobody has re-verified yet. Pass: exactly the AI ring and the village are flagged, with
           the bridge human as the ring's bridge. The hamlet (one link out) is NOT flagged: its
           confirmed bonds make it human on its own.
  after:   the village passed re-verification (a verified community). Pass: only the ring is flagged
           (even ignoring the 30-day no-reflag rule), the village scores above the cutoff on its own.
  half:    only half the village re-verified. Pass: only the ring (the community lifts the rest).
  nobonds: control, the bond history is ignored. Pass: the hamlet IS flagged too (ring, village,
           hamlet), so it's the bonds that keep it out, not its shape.
"""
import sys

import demo_network
from seed_demo_network import demo_activity, demo_bond_checks, uid
from sybilrank import (REVERIFY_EVIDENCE, bond_evidence, bond_pairs, build_graph, evidence_seeds,
                       find_suspicious_clusters, sybilrank)


def check(net, seed):
    users = [{"id": k, "status": "member", "is_root": n["is_root"], "trust_penalty": 0}
             for k, n in net.nodes.items()]
    vouches = [{"voucher_id": e["voucher"], "vouchee_id": e["vouchee"]} for e in net.edges.values()]
    g = build_graph(users, vouches)
    roots = [k for k, n in net.nodes.items() if n["is_root"]]
    key = {uid(k): k for k in net.nodes}
    evidence: dict[str, float] = {}
    for r in demo_activity(net, seed):
        evidence[key[r["user_id"]]] = evidence.get(key[r["user_id"]], 0) + r["delta"]
    bond_ev, bonded, confirmed = bond_evidence(g, bond_pairs(demo_bond_checks(net, seed)))
    group = lambda v: net.nodes[v]["group"]
    village = set(net.keys("village"))
    hamlet = set(net.keys("hamlet"))

    out = {}
    for scenario in ("before", "after", "half", "nobonds"):
        ev, verified, exempt, bonds = dict(evidence), set(), set(), {}
        if scenario != "nobonds":
            verified, exempt, bonds = set(bonded), set(bonded), bond_ev
        if scenario in ("after", "half"):
            verified |= village  # a community that mostly passed: all its members may seed
            passers = sorted(village) if scenario == "after" else sorted(village)[: len(village) // 2]
            for v in passers:
                ev[v] = ev.get(v, 0) + REVERIFY_EVIDENCE
        seeds = evidence_seeds(g, roots, ev, verified, bonds=bonds)
        score = sybilrank(g, roots, seeds=seeds)
        clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt=exempt)
        only = lambda grp: next((c for c in clusters if all(group(m) == grp for m in c["member_ids"])), None)
        ring, has_village, has_hamlet = only("ai"), only("village"), only("hamlet")
        ring_ok = (ring and len(ring["member_ids"]) == 20
                   and [group(b) for b in ring["bridge_ids"]] == ["bridge"])
        village_ok = has_village and len(has_village["member_ids"]) == len(village)
        if scenario == "before":
            good = len(clusters) == 2 and ring_ok and village_ok
        elif scenario == "nobonds":
            good = len(clusters) == 3 and ring_ok and village_ok and has_hamlet and len(has_hamlet["member_ids"]) == len(hamlet)
        else:
            good = len(clusters) == 1 and ring_ok
        out[scenario] = {
            "good": bool(good), "cutoff": cutoff, "flags": len(clusters),
            "ring_max": max(score[m] for m in net.keys("ai")),
            "village_min": min(score[m] for m in village),
            "hamlet_min": min(score[m] for m in hamlet),
            "humans_min": min(score[v] for v in g if group(v) in ("human", "bridge", "victim")),
            "ai_seeds": sum(1 for v in seeds if group(v) == "ai"),
            "village_seeds": sum(1 for v in seeds if v in village),
            "hamlet_seeds": sum(1 for v in seeds if v in hamlet),
        }
    out["bonds"] = {"confirmed": len(confirmed), "hamlet_verified": len(bonded & hamlet),
                    "ai_verified": sum(1 for v in bonded if group(v) == "ai")}
    return out


SCENARIOS = ("before", "after", "half", "nobonds")
seeds = range(int(sys.argv[1]) if len(sys.argv) > 1 else 10)
ok = {s: 0 for s in SCENARIOS}
lo = {"after": [], "half": [], "hamlet": []}
ai_verified = 0
for seed in seeds:
    r = check(demo_network.build(seed), seed)
    for s in SCENARIOS:
        ok[s] += r[s]["good"]
    for s in ("after", "half"):
        lo[s].append(r[s]["village_min"])
    lo["hamlet"].append(r["before"]["hamlet_min"])
    ai_verified += r["bonds"]["ai_verified"]
    fmt = lambda x: (f"{'OK ' if x['good'] else 'BAD'} flags={x['flags']} cut={x['cutoff']:.2f} "
                     f"ring_max={x['ring_max']:.2f} village_min={x['village_min']:.2f} hamlet_min={x['hamlet_min']:.2f} "
                     f"humans_min={x['humans_min']:.2f} seeds(ai={x['ai_seeds']}, village={x['village_seeds']}, hamlet={x['hamlet_seeds']})")
    b = r["bonds"]
    print(f"seed {seed:2}  bonds: {b['confirmed']} confirmed, hamlet {b['hamlet_verified']}/12 verified, ai {b['ai_verified']}")
    for s in SCENARIOS:
        print(f"         {s + ':':8} {fmt(r[s])}")
n = len(seeds)
print(f"\nbefore re-verification: {ok['before']}/{n} flag exactly the ring and the village, not the hamlet "
      f"(hamlet min {min(lo['hamlet']):.2f}-{max(lo['hamlet']):.2f})")
print(f"after the village passes: {ok['after']}/{n} flag only the ring "
      f"(village min {min(lo['after']):.2f}-{max(lo['after']):.2f})")
print(f"only half re-verified:   {ok['half']}/{n} flag only the ring "
      f"(lowest villager {min(lo['half']):.2f}-{max(lo['half']):.2f}: the community lifts the rest)")
print(f"bonds ignored (control): {ok['nobonds']}/{n} also flag the hamlet")
print(f"AI accounts bond-verified: {ai_verified} (should be 0)")
