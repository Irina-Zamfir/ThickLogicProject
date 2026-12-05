"""SybilRank trust scoring and fake-cluster flagging (alin.md, step 3).

    python sybilrank.py              recompute trust_score for everyone, create flags, write graph.json
    python sybilrank.py --dry-run    same, but write nothing
    python sybilrank.py --offline    run on the in-memory demo network (no database), for tuning

Algorithm: Cao et al., "Aiding the Detection of Fake Accounts in Large Scale Social Online
Services" (SybilRank, NSDI 2012). Trust starts at the roots and spreads along vouches for only
ceil(log2(n)) steps. Walks don't have time to cross a narrow bridge into a fake cluster, so the
cluster ends up with very little trust. Running to convergence would even everything out.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median

import networkx as nx

# --- tuning (alin.md step 3; checked on the demo network) -----------------------------------
CUTOFF_RATIO = 0.45          # candidate if effective trust < 45% of the median member's.
                             # alin.md suggests starting at 20%. On 50 random demo networks
                             # (tune_offline.py) the AI ring stays below ~0.26, the 2-link village
                             # below ~0.35, and real humans above ~0.63, so 0.45 sits in the gap.
MIN_CLUSTER_SIZE = 3         # lone low-trust nodes are usually newcomers: ignore them
REFLAG_COOLDOWN_DAYS = 30    # people who passed re-verification aren't flagged again for this long
REVERIFY_DEADLINE_HOURS = float(os.environ.get("REVERIFY_DEADLINE_HOURS", "48"))  # mirrors constants.ts

# --- human evidence seeds (decision 8: isolated but real communities) ---------------------------
# Roots aren't the only place trust starts. Human actions plant a small extra seed at the person
# who did them, and the walks carry it to the people they're vouched with, then to their whole
# community, however far it is from the roots. So acting like a human raises your own trust, your
# vouchers' and your community's. Who may seed is gated, so a bot farm can't seed itself: you must
# already be in good standing (pass 1, roots only, above the cutoff), or have passed re-verification,
# or belong to a flagged group that mostly passed it (a verified community).
SEED_SHARE = 0.1             # a full seed starts with 10% of one root's trust
EVIDENCE_FULL = 30           # evidence points for a full seed (app activity points, ~a month of use)
REVERIFY_EVIDENCE = 15       # passing re-verification is half a seed (same 15 points as its activity
                             # event). At 30 the village jumped to ~1.5, above the typical member
EVIDENCE_DAYS = 90           # app activity window (mirrors ACTIVITY_WINDOW_DAYS in activity.ts)
REVERIFY_EVIDENCE_DAYS = 180 # passing re-verification counts this long
COMMUNITY_PASS_RATIO = 0.5   # a resolved flag where at least half passed is a verified community
REVERIFIED_REASON = "app:thicklogic:reverified"  # activity.ts: GATEWAY_APP_ID + "reverified"
STRIKES_TO_RESTRICT = 2      # mirrors defense.ts: at this many strikes you can't vouch or seed

GRAPH_STATUSES = ("member", "pending", "flagged")
ACTIVE_FLAG_STATUSES = ("open", "reverifying")
GRAPH_JSON = Path(__file__).resolve().parent.parent / "web" / "public" / "graph.json"


# --- pure functions (no database) -------------------------------------------------------------
def build_graph(users: list[dict], vouches: list[dict]) -> nx.Graph:
    """Undirected graph: a vouch is a relationship. Only active vouches between graph users."""
    g = nx.Graph()
    for u in users:
        if u["status"] in GRAPH_STATUSES:
            g.add_node(u["id"], **u)
    for v in vouches:
        a, b = v["voucher_id"], v["vouchee_id"]
        if not v.get("revoked") and a in g and b in g:
            g.add_edge(a, b)
    return g


def sybilrank(g: nx.Graph, roots: list[str], steps: int | None = None,
              seeds: dict[str, float] | None = None) -> dict[str, float]:
    """Degree-normalized trust after `steps` rounds of power iteration (early termination).
    Scaled so the median member scores 1.0, which makes penalties and cutoffs readable.
    `seeds`: extra starting trust per account, as a fraction of one root's (evidence_seeds)."""
    n = g.number_of_nodes()
    if n == 0:
        return {}
    roots = [r for r in roots if r in g]
    if not roots:
        raise SystemExit("No roots in the graph: SybilRank needs at least one trusted seed.")
    steps = steps or math.ceil(math.log2(max(n, 2)))

    root_share = n / len(roots)
    trust = {v: 0.0 for v in g}
    for r in roots:
        trust[r] = root_share
    for v, w in (seeds or {}).items():
        if v in g:
            trust[v] += w * root_share
    for _ in range(steps):
        new = {v: 0.0 for v in g}
        for u in g:
            d = g.degree(u)
            if d == 0:
                new[u] += trust[u]
                continue
            share = trust[u] / d
            for v in g[u]:
                new[v] += share
        trust = new

    score = {v: (trust[v] / g.degree(v) if g.degree(v) else 0.0) for v in g}
    member_scores = [score[v] for v in g if g.nodes[v].get("status") == "member" and score[v] > 0]
    scale = median(member_scores) if member_scores else 0.0
    if scale > 0:
        score = {v: s / scale for v, s in score.items()}
    return score


def effective(g: nx.Graph, score: dict[str, float]) -> tuple[dict[str, float], float]:
    """Score minus penalty per account, and the flagging cutoff (CUTOFF_RATIO of the median member)."""
    eff = {v: max(0.0, score.get(v, 0.0) - float(g.nodes[v].get("trust_penalty") or 0)) for v in g}
    member_eff = [eff[v] for v in g if g.nodes[v].get("status") == "member"]
    return eff, CUTOFF_RATIO * (median(member_eff) if member_eff else 0.0)


def evidence_seeds(g: nx.Graph, roots: list[str], evidence: dict[str, float],
                   verified: set[str]) -> dict[str, float]:
    """Who plants an extra seed, and how big (a fraction of one root's trust).
    `evidence`: human-action points per account (app activity, re-verification).
    `verified`: passed re-verification recently, or in a community that mostly passed it.
    Eligible, below STRIKES_TO_RESTRICT: members who can vouch and are above the cutoff on roots
    alone, or verified people (also when pending: removing their neighbours can cost them a vouch,
    and vouching for a neighbour who didn't re-verify gives them a strike; the strike's penalty
    already lowers their score, it shouldn't also cancel their proof of being human).
    A cluster that only farms app activity gets nothing."""
    base_eff, cutoff = effective(g, sybilrank(g, roots))
    seeds = {}
    for v, points in evidence.items():
        n = g.nodes.get(v) if v in g else None
        if not n or points <= 0 or n.get("is_root") or int(n.get("strikes") or 0) >= STRIKES_TO_RESTRICT:
            continue
        if v in verified:
            ok = n.get("status") in ("member", "pending")
        else:
            ok = n.get("status") == "member" and n.get("can_vouch") is not False and base_eff[v] >= cutoff
        if ok:
            seeds[v] = SEED_SHARE * min(1.0, points / EVIDENCE_FULL)
    return seeds


def find_suspicious_clusters(g: nx.Graph, score: dict[str, float], vouches: list[dict],
                             exempt: set[str]) -> tuple[list[dict], float]:
    """Low-trust connected groups of >= MIN_CLUSTER_SIZE, with the outsiders who vouched them in.
    `exempt`: roots, people already in an active flag, and people who recently passed re-verification."""
    eff, cutoff = effective(g, score)

    candidates = [v for v in g if eff[v] < cutoff and v not in exempt and not g.nodes[v].get("is_root")]
    clusters = []
    for comp in nx.connected_components(g.subgraph(candidates)):
        if len(comp) < MIN_CLUSTER_SIZE:
            continue
        bridges = sorted({v["voucher_id"] for v in vouches
                          if not v.get("revoked") and v["vouchee_id"] in comp
                          and v["voucher_id"] not in comp and v["voucher_id"] in g})
        clusters.append({
            "member_ids": sorted(comp),
            "bridge_ids": bridges,
            "avg_trust": sum(score.get(v, 0.0) for v in comp) / len(comp),
        })
    clusters.sort(key=lambda c: c["avg_trust"])
    return clusters, cutoff


def graph_json(g: nx.Graph, score: dict[str, float], vouches: list[dict], flags: list[dict]) -> dict:
    flagged = {m for f in flags for m in f["member_ids"]}
    bridge_edges = {(b, m) for f in flags for b in f["bridge_ids"] for m in f["member_ids"]}
    nodes = []
    for v in g:
        n = g.nodes[v]
        label = str(n.get("name", v)).removeprefix("demo_")
        kind = "root" if n.get("is_root") else ("flagged" if v in flagged else n.get("status", "member"))
        nodes.append({"id": v, "label": label, "type": kind,
                      "trust": round(score.get(v, 0.0), 4), "flagged": v in flagged})
    edges = [{"source": x["voucher_id"], "target": x["vouchee_id"],
              "bridge": (x["voucher_id"], x["vouchee_id"]) in bridge_edges}
             for x in vouches if not x.get("revoked") and x["voucher_id"] in g and x["vouchee_id"] in g]
    return {"generated_at": datetime.now(timezone.utc).isoformat(), "nodes": nodes, "edges": edges}


def summarize(g: nx.Graph, clusters: list[dict], cutoff: float, label=lambda v: v) -> str:
    lines = [f"{g.number_of_nodes()} nodes, {g.number_of_edges()} edges, "
             f"{len(clusters)} new flags (cutoff {cutoff:.3f})"]
    for i, c in enumerate(clusters, 1):
        lines.append(f"  flag {i}: {len(c['member_ids'])} accounts, avg trust {c['avg_trust']:.3f}, "
                     f"bridges: {[label(b) for b in c['bridge_ids']] or 'none'}")
    return "\n".join(lines)


# --- offline mode: tune on the in-memory demo network -----------------------------------------
def run_offline(seed: int = 42) -> None:
    import demo_network

    net = demo_network.build(seed)
    users = [{"id": k, "name": n["name"], "status": "member", "is_root": n["is_root"],
              "trust_penalty": 0} for k, n in net.nodes.items()]
    vouches = [{"voucher_id": e["voucher"], "vouchee_id": e["vouchee"], "revoked": False}
               for e in net.edges.values()]
    g = build_graph(users, vouches)
    from seed_demo_network import demo_activity, uid  # the demo's app activity, as evidence
    key = {uid(k): k for k in net.nodes}
    evidence: dict[str, float] = {}
    for r in demo_activity(net, seed):
        evidence[key[r["user_id"]]] = evidence.get(key[r["user_id"]], 0) + r["delta"]
    roots = [k for k, n in net.nodes.items() if n["is_root"]]
    score = sybilrank(g, roots, seeds=evidence_seeds(g, roots, evidence, verified=set()))
    clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt=set())

    group = lambda v: net.nodes[v]["group"]
    print(summarize(g, clusters, cutoff, label=lambda v: f"{v}({group(v)})"))
    for c in clusters:
        counts: dict[str, int] = {}
        for m in c["member_ids"]:
            counts[group(m)] = counts.get(group(m), 0) + 1
        print("    contains:", counts)

    by_group: dict[str, list[float]] = {}
    for v in g:
        by_group.setdefault(net.nodes[v]["cluster"] if group(v) == "human" else group(v), []).append(score[v])
    print("\nmin / median trust by group (cutoff %.3f):" % cutoff)
    for k, vals in sorted(by_group.items(), key=lambda kv: min(kv[1])):
        print(f"  {k:10} min {min(vals):.3f}  median {median(vals):.3f}  n={len(vals)}")


# --- database mode -----------------------------------------------------------------------------
def _when(ts: str) -> datetime:
    return datetime.fromisoformat(ts.replace("Z", "+00:00"))


def human_evidence(sb, flags: list[dict], status: dict[str, str], now: datetime) -> tuple[dict[str, float], set[str]]:
    """Evidence points per account (app activity in EVIDENCE_DAYS, re-verification in
    REVERIFY_EVIDENCE_DAYS) and the verified set: people who re-verified, plus the remaining members
    of resolved flags where at least COMMUNITY_PASS_RATIO passed (a verified community)."""
    since = (now - timedelta(days=REVERIFY_EVIDENCE_DAYS)).isoformat()
    activity_since = now - timedelta(days=EVIDENCE_DAYS)
    evidence: dict[str, float] = {}
    verified: set[str] = set()
    for start in range(0, 10**7, 1000):
        rows = (sb.table("trust_events").select("user_id,delta,reason,created_at")
                .like("reason", "app:%").gte("created_at", since)
                .order("id").range(start, start + 999).execute().data or [])
        for r in rows:
            uid = r["user_id"]
            if r["reason"] == REVERIFIED_REASON:
                verified.add(uid)
                evidence[uid] = evidence.get(uid, 0.0) + REVERIFY_EVIDENCE
            elif _when(r["created_at"]) >= activity_since:
                evidence[uid] = evidence.get(uid, 0.0) + float(r["delta"])
        if len(rows) < 1000:
            break

    for f in flags:
        if f["status"] not in ("cleared", "confirmed_fake") or not f.get("resolved_at"):
            continue
        if now - _when(f["resolved_at"]) > timedelta(days=REVERIFY_EVIDENCE_DAYS):
            continue
        members = f["member_ids"]
        kept = [m for m in members if status.get(m) in ("member", "pending")]  # passed (not removed)
        if members and len(kept) / len(members) >= COMMUNITY_PASS_RATIO:
            verified.update(kept)
    return evidence, verified


def run(dry_run: bool = False, no_flags: bool = False) -> dict:
    from db import client, fetch_all

    sb = client()
    users = fetch_all(sb, "users", "id,name,status,is_root,trust_score,trust_penalty,strikes,can_vouch")
    vouches = fetch_all(sb, "vouches", "voucher_id,vouchee_id,challenge_id,revoked", revoked=False)
    flags = fetch_all(sb, "flags", "id,member_ids,bridge_ids,status,resolved_at")

    now = datetime.now(timezone.utc)
    status = {u["id"]: u["status"] for u in users}
    g = build_graph(users, vouches)
    roots = [u["id"] for u in users if u["is_root"] and u["status"] != "removed"]
    evidence, verified = human_evidence(sb, flags, status, now)
    seeds = evidence_seeds(g, roots, evidence, verified)
    score = sybilrank(g, roots, seeds=seeds)
    print(f"{len(seeds)} human evidence seeds ({sum(1 for v in seeds if v in verified)} verified by re-verification)")

    # exempt: roots, people already under an active flag, people who recently passed re-verification
    exempt = set(roots)
    for f in flags:
        if f["status"] in ACTIVE_FLAG_STATUSES:
            exempt.update(f["member_ids"])
        elif f.get("resolved_at"):
            resolved = datetime.fromisoformat(f["resolved_at"].replace("Z", "+00:00"))
            if now - resolved < timedelta(days=REFLAG_COOLDOWN_DAYS):
                # passed = still here; pending too (removing the ones who failed can cost them a vouch)
                exempt.update(m for m in f["member_ids"] if status.get(m) in ("member", "pending"))
    clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt)
    if no_flags:
        clusters = []  # scores only: used right after seeding, so "Run trust" is what reveals the flags

    names = {u["id"]: u["name"] for u in users}
    print(summarize(g, clusters, cutoff, label=lambda v: names.get(v, v)))

    created = []
    if not dry_run:
        old = {u["id"]: float(u["trust_score"] or 0) for u in users}
        changed = [(v, s) for v, s in score.items() if abs(old.get(v, 0.0) - s) > 1e-9]

        local = threading.local()  # one HTTP connection per thread: sharing one HTTP/2 client breaks

        def write(item):
            if not hasattr(local, "sb"):
                local.sb = client()
            for attempt in range(3):
                try:
                    local.sb.table("users").update({"trust_score": item[1]}).eq("id", item[0]).execute()
                    return
                except Exception:  # noqa: BLE001 - transient network errors: reconnect and retry
                    if attempt == 2:
                        raise
                    local.sb = client()

        with ThreadPoolExecutor(max_workers=6) as pool:
            list(pool.map(write, changed))
        print(f"updated trust_score for {len(changed)} users")

        deadline = (now + timedelta(hours=REVERIFY_DEADLINE_HOURS)).isoformat()
        for c in clusters:
            row = {**c, "status": "open", "deadline": deadline}
            created.append(sb.table("flags").insert(row).execute().data[0])

        active = [f for f in flags if f["status"] in ACTIVE_FLAG_STATUSES] + created
        GRAPH_JSON.parent.mkdir(parents=True, exist_ok=True)
        GRAPH_JSON.write_text(json.dumps(graph_json(g, score, vouches, active), indent=1), encoding="utf-8")
        print(f"wrote {GRAPH_JSON}")

    return {"nodes": g.number_of_nodes(), "cutoff": cutoff,
            "created_flag_ids": [f["id"] for f in created],
            "clusters": [{"size": len(c["member_ids"]), "bridge_ids": c["bridge_ids"]} for c in clusters]}


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="compute and print, write nothing")
    ap.add_argument("--offline", action="store_true", help="use the in-memory demo network, no database")
    ap.add_argument("--json", action="store_true", help="print a JSON result line at the end (for the admin route)")
    ap.add_argument("--seed", type=int, default=42, help="demo network seed for --offline")
    ap.add_argument("--no-flags", action="store_true", help="write trust scores but create no flags")
    args = ap.parse_args()
    if args.offline:
        run_offline(args.seed)
    else:
        result = run(dry_run=args.dry_run, no_flags=args.no_flags)
        if args.json:
            print("RESULT " + json.dumps(result))
