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

# --- bond checks (decision 9: relationships proven over time) ------------------------------------
# Now and then, at a random time, two people linked by a vouch get the same short questions about
# their shared life (Raisa's question bank and scoring). Each check's outcome is logged for both of
# them in trust_events as "bond:<passed|failed|suspicious>:<other person's id>". A bond is confirmed
# after several passed checks spread over time with few failures. Someone with confirmed bonds to 2+
# people is bond-verified: they may plant a seed even when the roots' trust can't reach them, and
# they aren't flagged. So a remote community that keeps proving its bonds counts as human on its
# own, without anyone from the main network vouching it in. Constants mirrored in web/lib/bonds.ts.
BOND_PREFIX = "bond:"
BOND_DAYS = 365              # checks count for a year
BOND_CONFIRM_CHECKS = 3      # passed checks (on different days) to confirm a bond
BOND_MIN_SPAN_DAYS = 30      # first to last passed check: proof built over time, not in one sitting
BOND_MAX_FAIL_RATIO = 1 / 3  # failed or suspicious checks allowed per passed one (people misremember)
BOND_EVIDENCE = 5            # evidence points per confirmed bond...
BOND_EVIDENCE_MAX = 15       # ...up to half a seed (3 bonds), like passing re-verification. With
                             # uncapped full seeds the hamlet scored 1.4-1.7, above the typical member
BOND_MIN_PARTNERS = 2        # confirmed bonds with this many different people: bond-verified

# --- tight groups (a second detector, find_tight_groups) ----------------------------------------
# SybilRank only works while the ways into a ring are few. A ring that buys enough vouches from real
# people clears the cutoff: on the large network, bought vouches worth 60% of a ring's size freed
# the two smallest rings, 120% freed all five (and they then scored 1.3, above the typical member).
# But their vouches still almost all stay inside: conductance 0.07-0.10 against 0.23 or more for
# every real community, in both demo networks, with or without bought vouches.
TIGHT_CONDUCTANCE = 0.15     # flag a community whose vouches lead outside less than 15% of the time
LOUVAIN_SEED = 1             # communities() is deterministic for a given graph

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


def _walk(g: nx.Graph, start: dict[str, float], steps: int) -> dict[str, float]:
    """`steps` rounds of power iteration: each node splits its trust equally among its neighbours."""
    trust = {v: start.get(v, 0.0) for v in g}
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
    return trust


def sybilrank(g: nx.Graph, roots: list[str], steps: int | None = None,
              seeds: dict[str, float] | None = None, seed_nodes: set[str] | None = None) -> dict[str, float]:
    """Degree-normalized trust after `steps` rounds of power iteration (early termination).
    Scaled so the median member scores 1.0, which makes penalties and cutoffs readable.
    `seeds`: extra starting trust per account, as a fraction of one root's (evidence_seeds).
    `seed_nodes`: where seed trust may travel (evidence_seeds' evidence network). Root trust goes
    everywhere; seed trust only between people who are themselves in good standing or proven, so a
    proven community can't lift an AI ring it vouches in. None = everywhere (the old behaviour)."""
    n = g.number_of_nodes()
    if n == 0:
        return {}
    roots = [r for r in roots if r in g]
    if not roots:
        raise SystemExit("No roots in the graph: SybilRank needs at least one trusted seed.")
    steps = steps or math.ceil(math.log2(max(n, 2)))

    root_share = n / len(roots)
    trust = _walk(g, {r: root_share for r in roots}, steps)
    score = {v: (trust[v] / g.degree(v) if g.degree(v) else 0.0) for v in g}
    if seeds:
        h = g.subgraph(seed_nodes) if seed_nodes is not None else g
        start = {v: w * root_share for v, w in seeds.items() if v in h}
        for v, t in _walk(h, start, steps).items():  # linear: same result as one walk when h is g
            d = h.degree(v) or g.degree(v)
            score[v] += t / d if d else 0.0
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
                   verified: set[str], bonds: dict[str, float] | None = None) -> tuple[dict[str, float], set[str]]:
    """Who plants an extra seed, and how big (a fraction of one root's trust), plus the evidence
    network: everyone who could seed (and the roots). Pass both to sybilrank(seeds=, seed_nodes=):
    seed trust only travels between these people.
    `evidence`: human-action points per account (app activity, re-verification, confirmed bonds).
    `verified`: passed re-verification recently, in a community that mostly passed it, or
    bond-verified (confirmed bonds with BOND_MIN_PARTNERS people).
    Eligible, below STRIKES_TO_RESTRICT: members who can vouch and are above the cutoff on roots
    alone, or verified people (also when pending: removing their neighbours can cost them a vouch,
    and vouching for a neighbour who didn't re-verify gives them a strike; the strike's penalty
    already lowers their score, it shouldn't also cancel their proof of being human).
    A cluster that only farms app activity gets nothing.
    `bonds`: confirmed-bond points (bond_evidence). They count only for people the roots can't
    reach (below the cutoff on roots alone). Seeds are there to reach those people; on 20 demo
    networks, also seeding the well-connected majority raised the median, and with it the bar,
    until a half re-verified village fell back under it in 18 of 20."""
    base_eff, cutoff = effective(g, sybilrank(g, roots))
    evidence = dict(evidence)
    for v, points in (bonds or {}).items():
        if v in base_eff and base_eff[v] < cutoff:
            evidence[v] = evidence.get(v, 0.0) + points
    def eligible(v: str) -> bool:
        n = g.nodes[v]
        if int(n.get("strikes") or 0) >= STRIKES_TO_RESTRICT:
            return False
        if v in verified:
            return n.get("status") in ("member", "pending")
        return n.get("status") == "member" and n.get("can_vouch") is not False and base_eff[v] >= cutoff

    network = {v for v in g if g.nodes[v].get("is_root") or eligible(v)}
    seeds = {}
    for v, points in evidence.items():
        if v in network and points > 0 and not g.nodes[v].get("is_root"):
            seeds[v] = SEED_SHARE * min(1.0, points / EVIDENCE_FULL)
    return seeds, network


def bond_pairs(checks) -> dict[frozenset, dict]:
    """Per linked pair: passed and failed check days, first and last passed check.
    `checks`: (a, b, outcome, when) tuples; a check logged for both people (two rows) counts once,
    and so do several checks of one pair on the same day."""
    days: dict[frozenset, dict[str, set]] = {}
    for a, b, outcome, when in checks:
        if a == b:
            continue
        d = days.setdefault(frozenset((a, b)), {"passed": set(), "failed": set()})
        d["passed" if outcome == "passed" else "failed"].add(when.date())
    out = {}
    for pair, d in days.items():
        passed = sorted(d["passed"])
        out[pair] = {"passed": len(passed), "failed": len(d["failed"]),
                     "first": passed[0] if passed else None, "last": passed[-1] if passed else None}
    return out


def bond_confirmed(stat: dict) -> bool:
    return (stat["passed"] >= BOND_CONFIRM_CHECKS
            and (stat["last"] - stat["first"]).days >= BOND_MIN_SPAN_DAYS
            and stat["failed"] <= stat["passed"] * BOND_MAX_FAIL_RATIO)


def bond_evidence(g: nx.Graph, pairs: dict[frozenset, dict]) -> tuple[dict[str, float], set[str], set[frozenset]]:
    """Evidence points per account from confirmed bonds, the bond-verified set, and the confirmed
    pairs. Only pairs still linked by an active vouch count: a revoked vouch ends the bond."""
    confirmed = {p for p, s in pairs.items() if bond_confirmed(s) and g.has_edge(*p)}
    count: dict[str, int] = {}
    for p in confirmed:
        for v in p:
            count[v] = count.get(v, 0) + 1
    evidence = {v: float(min(BOND_EVIDENCE_MAX, BOND_EVIDENCE * c)) for v, c in count.items()}
    verified = {v for v, c in count.items() if c >= BOND_MIN_PARTNERS}
    return evidence, verified, confirmed


def communities(g: nx.Graph) -> list[set[str]]:
    """Natural communities (Louvain, fixed seed so every run splits the same graph the same way)."""
    if g.number_of_edges() == 0:
        return [{v} for v in g]
    return [set(c) for c in nx.community.louvain_communities(g, seed=LOUVAIN_SEED)]


def conductance(g: nx.Graph, group: set[str], total_volume: int | None = None) -> float:
    """Share of the group's vouch ends that lead outside it (cut / volume, the smaller side's)."""
    vol = sum(g.degree(v) for v in group)
    total = total_volume if total_volume is not None else 2 * g.number_of_edges()
    side = min(vol, total - vol)
    return nx.cut_size(g, group) / side if side else 0.0


def _split_by_community(g: nx.Graph, comp: set[str], community_of: dict[str, int]) -> list[set[str]]:
    """One low-trust component can be two groups that touch (an AI ring vouched in by a real
    village). Split it along community lines, so each is flagged and judged on its own: a mixed flag
    would look mostly real and spare the ring's bridges. Fragments too small to be a group join the
    part they're most linked to."""
    parts: dict[int, set[str]] = {}
    for v in comp:
        parts.setdefault(community_of.get(v, -1), set()).add(v)
    big = [p for p in parts.values() if len(p) >= MIN_CLUSTER_SIZE]
    if len(big) <= 1:
        return [comp]
    for p in (p for p in parts.values() if len(p) < MIN_CLUSTER_SIZE):
        max(big, key=lambda b: sum(1 for v in p for u in g[v] if u in b)).update(p)
    return big


def _cluster(group: set[str], score: dict[str, float], vouches: list[dict], g: nx.Graph, reason: str) -> dict:
    bridges = sorted({v["voucher_id"] for v in vouches
                      if not v.get("revoked") and v["vouchee_id"] in group
                      and v["voucher_id"] not in group and v["voucher_id"] in g})
    return {"member_ids": sorted(group), "bridge_ids": bridges,
            "avg_trust": sum(score.get(v, 0.0) for v in group) / len(group), "reason": reason}


def find_suspicious_clusters(g: nx.Graph, score: dict[str, float], vouches: list[dict],
                             exempt: set[str], comms: list[set[str]] | None = None) -> tuple[list[dict], float]:
    """Low-trust connected groups of >= MIN_CLUSTER_SIZE, with the outsiders who vouched them in.
    `exempt`: roots, people already in an active flag, and people who recently passed re-verification.
    `comms`: communities() to split components that are really two touching groups."""
    eff, cutoff = effective(g, score)
    community_of = {v: i for i, c in enumerate(comms or []) for v in c}

    candidates = [v for v in g if eff[v] < cutoff and v not in exempt and not g.nodes[v].get("is_root")]
    clusters = []
    for comp in nx.connected_components(g.subgraph(candidates)):
        if len(comp) < MIN_CLUSTER_SIZE:
            continue
        for part in (_split_by_community(g, set(comp), community_of) if comms else [set(comp)]):
            clusters.append(_cluster(part, score, vouches, g, "low_trust"))
    clusters.sort(key=lambda c: c["avg_trust"])
    return clusters, cutoff


def find_tight_groups(g: nx.Graph, score: dict[str, float], vouches: list[dict], exempt: set[str],
                      comms: list[set[str]], taken: set[str]) -> list[dict]:
    """The second detector: communities whose vouches almost all stay inside (conductance below
    TIGHT_CONDUCTANCE), whatever their score. An AI ring that bought enough vouches from real people
    clears SybilRank's cutoff (and then even seeds itself with farmed activity), but it still can't
    make its members know many people outside. Real communities link out far more.
    `exempt`: roots, active flags, re-verified or bond-verified people (proven communities have a
    narrow way in too; their proof decides). `taken`: already in a low-trust cluster this run.
    Returns each tight community with the members still to flag; detect() turns them into flags."""
    return [{"community": c, "rest": rest} for c, rest in _tight(g, comms, exempt, taken)]


def _tight(g: nx.Graph, comms: list[set[str]], exempt: set[str], taken: set[str]):
    """(community, its members not exempt and not already flagged) for every tight community.
    Tightness is measured on the community's unproven part: a proven hamlet that Louvain lumps in
    with its neighbours has one link out, which would make 40 ordinary people look closed off."""
    total = 2 * g.number_of_edges()
    for c in comms:
        unproven = {v for v in c if v not in exempt and not g.nodes[v].get("is_root")}
        if len(unproven) >= MIN_CLUSTER_SIZE and conductance(g, unproven, total) < TIGHT_CONDUCTANCE:
            yield c, unproven - taken


def detect(g: nx.Graph, score: dict[str, float], vouches: list[dict], exempt: set[str],
           proven: set[str]) -> tuple[list[dict], float]:
    """Both detectors: low-trust clusters (split along community lines), then tight groups.
    `proven`: re-verified, in a verified community, or bond-verified; exempt from the tight check."""
    comms = communities(g)
    clusters, cutoff = find_suspicious_clusters(g, score, vouches, exempt, comms)
    taken = {m for c in clusters for m in c["member_ids"]}
    for t in find_tight_groups(g, score, vouches, exempt | proven, comms, taken):
        comm, rest = t["community"], t["rest"]
        if not rest:
            continue
        # A ring that bought vouches for some members: those clear the cutoff, the rest don't. Same
        # community, so one flag: the leftovers (any number) join the low-trust cluster inside it.
        hosts = [c for c in clusters if c["reason"].startswith("low_trust") and comm & set(c["member_ids"])]
        if hosts:
            host = max(hosts, key=lambda c: len(comm & set(c["member_ids"])))
            clusters[clusters.index(host)] = _cluster(set(host["member_ids"]) | rest, score, vouches, g, "low_trust+tight")
            continue
        for comp in nx.connected_components(g.subgraph(rest)):
            if len(comp) >= MIN_CLUSTER_SIZE:
                clusters.append(_cluster(set(comp), score, vouches, g, "tight"))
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
        why = " (tight: few links out)" if c.get("reason") == "tight" else ""
        lines.append(f"  flag {i}{why}: {len(c['member_ids'])} accounts, avg trust {c['avg_trust']:.3f}, "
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
    from seed_demo_network import demo_activity, demo_bond_checks, uid  # the demo's evidence
    key = {uid(k): k for k in net.nodes}
    evidence: dict[str, float] = {}
    for r in demo_activity(net, seed):
        evidence[key[r["user_id"]]] = evidence.get(key[r["user_id"]], 0) + r["delta"]
    bond_ev, bonded, _ = bond_evidence(g, bond_pairs(demo_bond_checks(net, seed)))
    roots = [k for k, n in net.nodes.items() if n["is_root"]]
    seeds, network = evidence_seeds(g, roots, evidence, verified=bonded, bonds=bond_ev)
    score = sybilrank(g, roots, seeds=seeds, seed_nodes=network)
    clusters, cutoff = detect(g, score, vouches, exempt=bonded, proven=bonded)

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


def bond_checks_db(sb, now: datetime) -> list[tuple]:
    """Bond check outcomes from trust_events ("bond:<outcome>:<other id>") in the last BOND_DAYS."""
    since = (now - timedelta(days=BOND_DAYS)).isoformat()
    checks = []
    for start in range(0, 10**7, 1000):
        rows = (sb.table("trust_events").select("user_id,reason,created_at")
                .like("reason", BOND_PREFIX + "%").gte("created_at", since)
                .order("id").range(start, start + 999).execute().data or [])
        for r in rows:
            parts = r["reason"].split(":")
            if len(parts) == 3:
                checks.append((r["user_id"], parts[2], parts[1], _when(r["created_at"])))
        if len(rows) < 1000:
            break
    return checks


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
    bond_ev, bonded, confirmed = bond_evidence(g, bond_pairs(bond_checks_db(sb, now)))
    seeds, network = evidence_seeds(g, roots, evidence, verified | bonded, bonds=bond_ev)
    score = sybilrank(g, roots, seeds=seeds, seed_nodes=network)
    print(f"{len(seeds)} human evidence seeds ({sum(1 for v in seeds if v in verified)} verified by re-verification, "
          f"{len(bonded)} bond-verified from {len(confirmed)} confirmed bonds)")

    # exempt: roots, bond-verified people, people already under an active flag, people who
    # recently passed re-verification
    exempt = set(roots) | bonded
    for f in flags:
        if f["status"] in ACTIVE_FLAG_STATUSES:
            exempt.update(f["member_ids"])
        elif f.get("resolved_at"):
            resolved = datetime.fromisoformat(f["resolved_at"].replace("Z", "+00:00"))
            if now - resolved < timedelta(days=REFLAG_COOLDOWN_DAYS):
                # passed = still here; pending too (removing the ones who failed can cost them a vouch)
                exempt.update(m for m in f["member_ids"] if status.get(m) in ("member", "pending"))
    clusters, cutoff = detect(g, score, vouches, exempt, proven=verified | bonded)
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
            row = {k: v for k, v in c.items() if k != "reason"} | {"status": "open", "deadline": deadline}
            created.append(sb.table("flags").insert(row).execute().data[0])

        active = [f for f in flags if f["status"] in ACTIVE_FLAG_STATUSES] + created
        GRAPH_JSON.parent.mkdir(parents=True, exist_ok=True)
        GRAPH_JSON.write_text(json.dumps(graph_json(g, score, vouches, active), indent=1), encoding="utf-8")
        print(f"wrote {GRAPH_JSON}")

    return {"nodes": g.number_of_nodes(), "cutoff": cutoff,
            "created_flag_ids": [f["id"] for f in created],
            "clusters": [{"size": len(c["member_ids"]), "bridge_ids": c["bridge_ids"], "reason": c["reason"]}
                         for c in clusters]}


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
