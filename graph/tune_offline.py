"""Checks the flagging rules on many random demo networks (no database), with human evidence seeds.

    python tune_offline.py [N]

Two scenarios per network, both with the demo's app activity (the AI ring farms it on purpose):
  before: nobody has re-verified yet. Pass: exactly the AI ring and the village are flagged, with the
          bridge human as the ring's bridge (activity must not hide the ring or the village).
  after:  the village passed re-verification (a verified community). Pass: only the ring is flagged
          (even ignoring the 30-day no-reflag rule), the village scores above the cutoff on its own.
"""
import sys

import demo_network
from seed_demo_network import demo_activity, uid
from sybilrank import REVERIFY_EVIDENCE, build_graph, evidence_seeds, find_suspicious_clusters, sybilrank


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
    group = lambda v: net.nodes[v]["group"]
    village = set(net.keys("village"))

    out = {}
    for scenario in ("before", "after", "half"):
        ev, verified = dict(evidence), set()
        if scenario != "before":
            verified = village  # a community that mostly passed: all its members may seed
            passers = sorted(village) if scenario == "after" else sorted(village)[: len(village) // 2]
            for v in passers:
                ev[v] = ev.get(v, 0) + REVERIFY_EVIDENCE
        seeds = evidence_seeds(g, roots, ev, verified)
        score = sybilrank(g, roots, seeds=seeds)
        clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt=set())
        ring = next((c for c in clusters if all(group(m) == "ai" for m in c["member_ids"])), None)
        has_village = next((c for c in clusters if all(group(m) == "village" for m in c["member_ids"])), None)
        ring_ok = (ring and len(ring["member_ids"]) == 20
                   and [group(b) for b in ring["bridge_ids"]] == ["bridge"])
        if scenario == "before":
            good = len(clusters) == 2 and ring_ok and has_village and len(has_village["member_ids"]) == len(village)
        else:
            good = len(clusters) == 1 and ring_ok
        out[scenario] = {
            "good": bool(good), "cutoff": cutoff, "flags": len(clusters),
            "ring_max": max(score[m] for m in net.keys("ai")),
            "village_min": min(score[m] for m in village),
            "humans_min": min(score[v] for v in g if group(v) in ("human", "bridge", "victim")),
            "ai_seeds": sum(1 for v in seeds if group(v) == "ai"),
            "village_seeds": sum(1 for v in seeds if v in village),
        }
    return out


seeds = range(int(sys.argv[1]) if len(sys.argv) > 1 else 10)
ok = {"before": 0, "after": 0, "half": 0}
lo = {"after": [], "half": []}
for seed in seeds:
    r = check(demo_network.build(seed), seed)
    for s in ok:
        ok[s] += r[s]["good"]
    for s in lo:
        lo[s].append(r[s]["village_min"])
    fmt = lambda x: (f"{'OK ' if x['good'] else 'BAD'} flags={x['flags']} cut={x['cutoff']:.2f} "
                     f"ring_max={x['ring_max']:.2f} village_min={x['village_min']:.2f} "
                     f"humans_min={x['humans_min']:.2f} seeds(ai={x['ai_seeds']}, village={x['village_seeds']})")
    print(f"seed {seed:2}  before: {fmt(r['before'])}\n         after:  {fmt(r['after'])}\n         half:   {fmt(r['half'])}")
print(f"\nbefore re-verification: {ok['before']}/{len(seeds)} flag exactly the ring and the village")
print(f"after the village passes: {ok['after']}/{len(seeds)} flag only the ring "
      f"(village min {min(lo['after']):.2f}-{max(lo['after']):.2f})")
print(f"only half re-verified:   {ok['half']}/{len(seeds)} flag only the ring "
      f"(lowest villager {min(lo['half']):.2f}-{max(lo['half']):.2f}: the community lifts the rest)")
