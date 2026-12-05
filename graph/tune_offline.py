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
  attach:  attack, a second ring of 12 is vouched in by 8 hamlet members. Pass: it's flagged as its
           own group (bridges: hamlet members only), the hamlet still isn't, plus the ring and village.
  bought:  attack, the ring bought 24 vouches from real people (enough to clear SybilRank's cutoff
           in every network). Pass: the ring is still flagged, all 20 (by the tight-group detector),
           plus the village, and no real person is.
"""
import random
import sys

import demo_network
from seed_demo_network import demo_activity, demo_bond_checks, uid
from sybilrank import (REVERIFY_EVIDENCE, TIGHT_CONDUCTANCE, bond_evidence, bond_pairs, build_graph, communities,
                       conductance, detect, evidence_seeds, sybilrank)

SCENARIOS = ("before", "after", "half", "nobonds", "attach", "bought")
HUMAN = ("human", "bridge", "victim", "hamlet", "village", "root")


def attack(net, seed, scenario):
    rng = random.Random(seed * 31 + len(scenario))
    if scenario == "attach":
        ring2 = [f"x{i}" for i in range(12)]
        for k in ring2:
            net.add_node(k, k, "ai2", "ring2")
        demo_network._dense(net, rng, ring2, 0.9, ["friend", "coworker"])
        for i, h in enumerate(rng.sample(net.keys("hamlet"), 8)):
            net.add_edge(h, ring2[i % 12], "friend", voucher=h)
    elif scenario == "bought":
        ring = net.keys("ai")
        for h in rng.sample(net.keys("human"), 24):  # real people who sold one vouch each
            net.add_edge(h, rng.choice(ring), "friend", voucher=h)


def check(seed):
    out = {}
    for scenario in SCENARIOS:
        net = demo_network.build(seed)
        attack(net, seed, scenario)
        users = [{"id": k, "status": "member", "is_root": n["is_root"], "trust_penalty": 0}
                 for k, n in net.nodes.items()]
        vouches = [{"voucher_id": e["voucher"], "vouchee_id": e["vouchee"]} for e in net.edges.values()]
        g = build_graph(users, vouches)
        roots = [k for k, n in net.nodes.items() if n["is_root"]]
        key = {uid(k): k for k in net.nodes}
        ev: dict[str, float] = {}
        for r in demo_activity(net, seed):
            if r["user_id"] in key:
                ev[key[r["user_id"]]] = ev.get(key[r["user_id"]], 0) + r["delta"]
        for k in net.keys("ai2"):
            ev[k] = 30  # the attached ring farms activity too
        bond_ev, bonded, confirmed = bond_evidence(g, bond_pairs(demo_bond_checks(net, seed)))
        group = lambda v: net.nodes[v]["group"]
        village, hamlet = set(net.keys("village")), set(net.keys("hamlet"))

        verified, exempt, bonds = set(), set(), {}
        if scenario != "nobonds":
            verified, exempt, bonds = set(bonded), set(bonded), bond_ev
        if scenario in ("after", "half"):
            verified |= village  # a community that mostly passed: all its members may seed
            passers = sorted(village) if scenario == "after" else sorted(village)[: len(village) // 2]
            for v in passers:
                ev[v] = ev.get(v, 0) + REVERIFY_EVIDENCE
        seeds, network = evidence_seeds(g, roots, ev, verified, bonds=bonds)
        score = sybilrank(g, roots, seeds=seeds, seed_nodes=network)
        clusters, cutoff = detect(g, score, vouches, exempt=exempt, proven=verified)
        only = lambda grp: next((c for c in clusters if all(group(m) == grp for m in c["member_ids"])), None)
        ring, has_village, has_hamlet, ring2 = only("ai"), only("village"), only("hamlet"), only("ai2")
        ring_ok = ring and len(ring["member_ids"]) == 20
        bridge_ok = ring_ok and [group(b) for b in ring["bridge_ids"]] == ["bridge"]
        village_ok = has_village and len(has_village["member_ids"]) == len(village)
        humans_flagged = sum(1 for c in clusters for m in c["member_ids"] if group(m) in ("human", "bridge", "victim", "hamlet"))
        if scenario == "before":
            good = len(clusters) == 2 and bridge_ok and village_ok
        elif scenario == "nobonds":
            good = len(clusters) == 3 and bridge_ok and village_ok and has_hamlet and len(has_hamlet["member_ids"]) == len(hamlet)
        elif scenario == "attach":
            good = (len(clusters) == 3 and bridge_ok and village_ok and ring2 and len(ring2["member_ids"]) == 12
                    and all(b in hamlet for b in ring2["bridge_ids"]) and not has_hamlet)
        elif scenario == "bought":
            good = len(clusters) == 2 and ring_ok and village_ok and humans_flagged == 0
        else:
            good = len(clusters) == 1 and bridge_ok
        # margin of the tight-group detector: the most closed-off unproven part of any community of
        # ordinary people (no AI, no remote village or hamlet), against TIGHT_CONDUCTANCE
        total = 2 * g.number_of_edges()
        human_phi = [conductance(g, part, total) for c in communities(g)
                     for part in [{v for v in c if v not in verified and not g.nodes[v].get("is_root")}]
                     if len(part) >= 3 and all(group(v) in ("human", "bridge", "victim") for v in part)]
        out[scenario] = {
            "good": bool(good), "cutoff": cutoff, "flags": len(clusters),
            "human_phi": min(human_phi, default=1.0),
            "ring_max": max(score[m] for m in net.keys("ai")),
            "ring_by": ring["reason"] if ring else "-",
            "ring2_max": max((score[m] for m in net.keys("ai2")), default=0.0),
            "village_min": min(score[m] for m in village),
            "hamlet_min": min(score[m] for m in hamlet),
            "humans_min": min(score[v] for v in g if group(v) in ("human", "bridge", "victim")),
            "seeds": {k: sum(1 for v in seeds if group(v) == k) for k in ("ai", "ai2", "village", "hamlet")},
        }
        if scenario == "before":
            out["bonds"] = {"confirmed": len(confirmed), "hamlet_verified": len(bonded & hamlet),
                            "ai_verified": sum(1 for v in bonded if group(v) in ("ai", "ai2"))}
    return out


if __name__ == "__main__":
    n = int(sys.argv[1]) if len(sys.argv) > 1 else 10
    ok = {s: 0 for s in SCENARIOS}
    lo = {"after": [], "half": [], "hamlet": [], "bought_ring": [], "ring2": []}
    by = {}
    ai_verified = 0
    phi: list[float] = []
    for seed in range(n):
        r = check(seed)
        for s in SCENARIOS:
            ok[s] += r[s]["good"]
        for s in ("after", "half"):
            lo[s].append(r[s]["village_min"])
        lo["hamlet"].append(r["before"]["hamlet_min"])
        lo["bought_ring"].append(r["bought"]["ring_max"])
        lo["ring2"].append(r["attach"]["ring2_max"])
        by[r["bought"]["ring_by"]] = by.get(r["bought"]["ring_by"], 0) + 1
        ai_verified += r["bonds"]["ai_verified"]
        phi.extend(r[s]["human_phi"] for s in SCENARIOS)
        b = r["bonds"]
        print(f"seed {seed:2}  bonds: {b['confirmed']} confirmed, hamlet {b['hamlet_verified']}/12 verified, ai {b['ai_verified']}")
        for s in SCENARIOS:
            x = r[s]
            print(f"         {s + ':':8} {'OK ' if x['good'] else 'BAD'} flags={x['flags']} cut={x['cutoff']:.2f} "
                  f"ring_max={x['ring_max']:.2f} ({x['ring_by']}) ring2_max={x['ring2_max']:.2f} village_min={x['village_min']:.2f} "
                  f"hamlet_min={x['hamlet_min']:.2f} humans_min={x['humans_min']:.2f} seeds={x['seeds']}")
    print(f"\nbefore re-verification: {ok['before']}/{n} flag exactly the ring and the village, not the hamlet "
          f"(hamlet min {min(lo['hamlet']):.2f}-{max(lo['hamlet']):.2f})")
    print(f"after the village passes: {ok['after']}/{n} flag only the ring "
          f"(village min {min(lo['after']):.2f}-{max(lo['after']):.2f})")
    print(f"only half re-verified:   {ok['half']}/{n} flag only the ring "
          f"(lowest villager {min(lo['half']):.2f}-{max(lo['half']):.2f}: the community lifts the rest)")
    print(f"bonds ignored (control): {ok['nobonds']}/{n} also flag the hamlet")
    print(f"ring vouched in by the hamlet: {ok['attach']}/{n} flag it on its own, hamlet not flagged "
          f"(attached ring max {max(lo['ring2']):.2f})")
    print(f"ring bought 24 vouches:  {ok['bought']}/{n} still flag the whole ring and no real person "
          f"(ring max {min(lo['bought_ring']):.2f}-{max(lo['bought_ring']):.2f}; caught by {by})")
    print(f"AI accounts bond-verified: {ai_verified} (should be 0)")
    print(f"most closed-off community of ordinary people: conductance {min(phi):.3f} "
          f"(tight-group threshold {TIGHT_CONDUCTANCE})")
