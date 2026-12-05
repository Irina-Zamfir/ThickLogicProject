"""Checks the flagging rules on many random demo networks (no database).
Pass: every run flags exactly the AI ring and the village, with the bridge human as the ring's bridge."""
import sys

import demo_network
from sybilrank import build_graph, find_suspicious_clusters, sybilrank

seeds = range(int(sys.argv[1]) if len(sys.argv) > 1 else 10)
ok = 0
for seed in seeds:
    net = demo_network.build(seed)
    users = [{"id": k, "status": "member", "is_root": n["is_root"], "trust_penalty": 0}
             for k, n in net.nodes.items()]
    vouches = [{"voucher_id": e["voucher"], "vouchee_id": e["vouchee"]} for e in net.edges.values()]
    g = build_graph(users, vouches)
    score = sybilrank(g, [k for k, n in net.nodes.items() if n["is_root"]])
    clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt=set())

    group = lambda v: net.nodes[v]["group"]
    found = sorted({frozenset(group(m) for m in c["member_ids"]) for c in clusters}, key=sorted)
    ring = next((c for c in clusters if all(group(m) == "ai" for m in c["member_ids"])), None)
    village = next((c for c in clusters if all(group(m) == "village" for m in c["member_ids"])), None)
    humans_lo = min(score[v] for v in g if group(v) in ("human", "bridge", "victim"))
    lowest = sorted((score[v], group(v), net.nodes[v]["cluster"]) for v in g
                    if group(v) in ("human", "bridge", "victim"))[:2]
    good = (len(clusters) == 2 and ring and len(ring["member_ids"]) == 20 and village
            and len(village["member_ids"]) == len(net.keys("village"))
            and [group(b) for b in ring["bridge_ids"]] == ["bridge"])
    ok += bool(good)
    print(f"seed {seed:2}: {'OK ' if good else 'BAD'} flags={[sorted(s) for s in found]} "
          f"ring_max={max(score[m] for m in net.keys('ai')):.3f} "
          f"village_max={max(score[m] for m in net.keys('village')):.3f} humans_min={humans_lo:.3f} "
          f"lowest={[(round(s, 2), c) for s, _, c in lowest]}")
print(f"\n{ok}/{len(seeds)} networks flagged exactly the ring and the village")
