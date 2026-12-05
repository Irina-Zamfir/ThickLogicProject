"""Builds the demo network in memory (no database). seed_demo_network.py writes it to Supabase,
and sybilrank.py --offline runs on it directly for tuning.

Shape (see alin.md, step 2):
- 5 roots
- ~100 humans in realistic clusters (families, friend groups, coworkers, a dorm), with many
  links between clusters, every human with >= MIN_VOUCHES vouches
- a remote village of 12 real humans attached by only 2 links (should be flagged, then pass)
- an AI ring of 20 accounts, densely vouched among themselves, attached through one bridge
  human who vouched for 2 of them
- one "victim" human vouched for by MIN_VOUCHES - 1 humans and 1 AI account (loses a vouch
  when the ring goes)
- a hamlet of 12 real humans attached by a single link, whose relationships are proven by bond
  checks over the past year (should NOT be flagged: it counts as human on its own)
"""
from __future__ import annotations

import random
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

MIN_VOUCHES = 5  # VOUCHES_REQUIRED in web/lib/constants.ts
VILLAGE_SIZE = 12
HAMLET_SIZE = 12  # 1 link out: 12 * 5 - 1 inner vouches needed, 66 pairs available
# Every vouch is one relationship with one direction, so n people need >= MIN_VOUCHES * n
# relationships between them: about 2 * MIN_VOUCHES per person, plus slack for the orientation.
MIN_RELATIONSHIPS = 2 * MIN_VOUCHES + 2

FIRST = ["Ana", "Andrei", "Bianca", "Bogdan", "Camelia", "Catalin", "Corina", "Cosmin", "Daria",
         "Dorin", "Elena", "Emil", "Florina", "Gelu", "Georgiana", "Horia", "Ilinca", "Ionut",
         "Irina", "Iulian", "Larisa", "Liviu", "Lucia", "Marius", "Mihaela", "Mircea", "Nicoleta",
         "Octavian", "Oana", "Paul", "Raluca", "Radu", "Sabina", "Sorin", "Stefania", "Tudor",
         "Teodora", "Valentin", "Vlad", "Viorica", "Adina", "Alexandru", "Cristian", "Diana",
         "Eugen", "Gabriel", "Loredana", "Madalina", "Nicu", "Petra", "Roxana", "Silviu"]
LAST = ["Popescu", "Ionescu", "Popa", "Stan", "Dumitru", "Stoica", "Gheorghe", "Matei", "Ciobanu",
        "Rusu", "Munteanu", "Moldovan", "Lungu", "Constantin", "Marin", "Tudor", "Florea", "Dinu",
        "Barbu", "Neagu", "Nistor", "Ene", "Cristea", "Toma", "Sandu", "Avram", "Preda", "Oprea",
        "Ilie", "Dobre", "Voicu", "Vasile", "Radu", "Mihai", "Lazar", "Badea"]

FAMILY_REL = ["mother", "father", "sibling", "grandparent", "aunt_uncle", "cousin"]
CROSS_REL = ["cousin", "friend", "neighbor", "coworker", "classmate", "partner"]
ROOT_REL = ["friend", "neighbor", "teacher", "coworker", "aunt_uncle"]


@dataclass
class DemoNetwork:
    nodes: dict[str, dict] = field(default_factory=dict)      # key -> {name, group, cluster, is_root}
    edges: dict[frozenset, dict] = field(default_factory=dict)  # {a,b} -> {voucher, vouchee, relation, fixed}

    def add_node(self, key: str, name: str, group: str, cluster: str, is_root: bool = False):
        self.nodes[key] = {"name": name, "group": group, "cluster": cluster, "is_root": is_root}

    def add_edge(self, a: str, b: str, relation: str, voucher: str | None = None):
        """Undirected relationship. If voucher is given, the direction is fixed."""
        if a == b:
            return
        k = frozenset((a, b))
        if k in self.edges:
            return
        if voucher is None:
            self.edges[k] = {"voucher": a, "vouchee": b, "relation": relation, "fixed": False}
        else:
            other = b if voucher == a else a
            self.edges[k] = {"voucher": voucher, "vouchee": other, "relation": relation, "fixed": True}

    def keys(self, group: str) -> list[str]:
        return [k for k, n in self.nodes.items() if n["group"] == group]

    def in_degree(self) -> dict[str, int]:
        deg = {k: 0 for k in self.nodes}
        for e in self.edges.values():
            deg[e["vouchee"]] += 1
        return deg


def _names(rng: random.Random):
    used: set[str] = set()

    def make(last: str | None = None) -> str:
        for _ in range(1000):
            n = f"{rng.choice(FIRST)} {last or rng.choice(LAST)}"
            if n not in used:
                used.add(n)
                return n
        raise RuntimeError("ran out of names")
    return make


def _dense(net: DemoNetwork, rng: random.Random, members: list[str], p: float, rels: list[str]):
    """Random dense cluster, then a chain so it's always connected."""
    for i, a in enumerate(members):
        for b in members[i + 1:]:
            if rng.random() < p:
                net.add_edge(a, b, rng.choice(rels))
    for a, b in zip(members, members[1:]):
        net.add_edge(a, b, rng.choice(rels))


def build(seed: int = 42) -> DemoNetwork:
    rng = random.Random(seed)
    name = _names(rng)
    net = DemoNetwork()

    # --- roots
    for i in range(5):
        net.add_node(f"root{i}", name(), "root", "roots", is_root=True)

    # --- human clusters
    clusters: list[tuple[str, list[str]]] = []
    hid = 0

    def humans(cluster: str, size: int, last: str | None = None) -> list[str]:
        nonlocal hid
        out = []
        for _ in range(size):
            k = f"h{hid}"
            hid += 1
            net.add_node(k, name(last), "human", cluster)
            out.append(k)
        clusters.append((cluster, out))
        return out

    for f in range(10):  # families: 4-6 people, everyone knows everyone
        fam = humans(f"family{f}", rng.randint(4, 6), last=LAST[f])
        _dense(net, rng, fam, 1.0, FAMILY_REL)
    for g in range(4):   # friend groups
        _dense(net, rng, humans(f"friends{g}", 6), 0.7, ["friend"])
    for t in range(2):   # coworkers
        _dense(net, rng, humans(f"work{t}", 8), 0.5, ["coworker"])
    _dense(net, rng, humans("dorm", 10), 0.4, ["roommate", "classmate"])

    mainland = net.keys("human")

    # many links between clusters (cousins in other cities, coworkers who are also friends)
    for h in mainland:
        for _ in range(rng.choice([2, 3, 3, 4, 5])):
            other = rng.choice(mainland)
            if net.nodes[other]["cluster"] != net.nodes[h]["cluster"]:
                net.add_edge(h, other, rng.choice(CROSS_REL))
    # everyone needs MIN_VOUCHES vouches, so everyone needs enough relationships to have slack
    degree = {k: 0 for k in net.nodes}
    for e in net.edges:
        for k in e:
            degree[k] += 1
    for h in mainland:
        while degree[h] < MIN_RELATIONSHIPS:
            other = rng.choice(mainland)
            if net.nodes[other]["cluster"] != net.nodes[h]["cluster"] and frozenset((h, other)) not in net.edges:
                net.add_edge(h, other, rng.choice(CROSS_REL))
                degree[h] += 1
                degree[other] += 1

    # roots are real people inside the network, each knows people in several clusters
    for r in net.keys("root"):
        for c_name, c_members in rng.sample(clusters, 8):
            net.add_edge(r, rng.choice(c_members), rng.choice(ROOT_REL), voucher=r)

    # --- remote village: real humans, attached by only 2 links
    village = []
    for i in range(VILLAGE_SIZE):
        k = f"v{i}"
        net.add_node(k, name(("Ursu", "Bratu", "Lupu")[i * 3 // VILLAGE_SIZE]), "village", "village")
        village.append(k)
    # n people need n * MIN_VOUCHES vouches but only 2 come from outside, so a village needs
    # nearly all of its inner links. Small villages are like that: everyone knows everyone.
    _isolated(net, rng, village, links_out=2)
    attach = rng.sample(mainland, 2)
    net.add_edge(attach[0], village[0], "cousin", voucher=attach[0])
    net.add_edge(attach[1], village[1], "friend", voucher=attach[1])

    # --- AI ring: 20 accounts, densely vouched among themselves
    ring = []
    for i in range(20):
        k = f"ai{i}"
        net.add_node(k, name(), "ai", "ring")
        ring.append(k)
    _dense(net, rng, ring, 0.7, ["friend", "coworker", "classmate", "cousin"])
    bridge = rng.choice([h for h in mainland if h not in attach])
    net.nodes[bridge]["group"] = "bridge"
    net.add_edge(bridge, ring[0], "friend", voucher=bridge)
    net.add_edge(bridge, ring[1], "coworker", voucher=bridge)

    # --- victim: a real human with exactly MIN_VOUCHES vouches, one of them from an AI account
    net.add_node("victim", name(), "victim", "victim")
    v_humans = rng.sample([h for h in mainland if h not in (bridge, *attach)], MIN_VOUCHES - 1)
    for h, rel in zip(v_humans, ["friend", "neighbor", "coworker", "classmate", "friend", "neighbor"]):
        net.add_edge(h, "victim", rel, voucher=h)
    net.add_edge(ring[5], "victim", "coworker", voucher=ring[5])

    # --- hamlet: real humans, one link out, bonds proven by checks (separate generator, added
    # last, so everything above stays exactly as it was before the hamlet existed)
    hrng = random.Random(seed + 1000)
    taken = {n["name"] for n in net.nodes.values()}
    hamlet = []
    for i in range(HAMLET_SIZE):
        surname = ("Ene", "Toma", "Sandu")[i * 3 // HAMLET_SIZE]
        first = next(f for f in hrng.sample(FIRST, len(FIRST)) if f"{f} {surname}" not in taken)
        taken.add(f"{first} {surname}")
        net.add_node(f"hm{i}", f"{first} {surname}", "hamlet", "hamlet")
        hamlet.append(f"hm{i}")
    _isolated(net, hrng, hamlet, links_out=1)
    link = hrng.choice([h for h in mainland if h not in (bridge, *attach, *v_humans)])
    net.add_edge(link, hamlet[0], "cousin", voucher=link)

    _orient(net, rng)
    return net


def _isolated(net: DemoNetwork, rng: random.Random, members: list[str], links_out: int):
    """A remote community. n people need n * MIN_VOUCHES vouches but only `links_out` come from
    outside, so it needs nearly all of its inner links: everyone knows everyone."""
    rels = ["neighbor", "cousin", "sibling", "grandparent"]
    _dense(net, rng, members, 0.9, rels)
    pairs = len(members) * (len(members) - 1) // 2
    need = len(members) * MIN_VOUCHES - links_out + 2  # inner vouches needed, plus a little slack
    missing = [(a, b) for i, a in enumerate(members) for b in members[i + 1:]
               if frozenset((a, b)) not in net.edges]
    rng.shuffle(missing)
    while pairs - len(missing) < need and missing:
        net.add_edge(*missing.pop(), rng.choice(rels))


def simulate_bond_checks(net: DemoNetwork, rng: random.Random, bonded=lambda cluster: False,
                         now: datetime | None = None) -> list[tuple[str, str, str, datetime]]:
    """Bond check history over the past year: (a, b, outcome, when) per check.
    - pairs inside a `bonded(cluster)` community: checked 3-6 times over the year, nearly all pass
    - other real people: about 1 pair in 4 was checked 1-4 times, mostly passed
    - AI accounts: about 1 pair in 3 tried 1-3 times; they rarely pass (the answers don't match a
      shared life) and copying each other's answers is caught as suspicious
    - remote villages not marked bonded: never checked yet; links between groups: not checked"""
    now = now or datetime.now(timezone.utc)
    out = []

    def checks(a, b, n, p_pass, fail="failed"):
        for d in sorted(rng.sample(range(2, 360), n)):
            outcome = "passed" if rng.random() < p_pass else fail
            out.append((a, b, outcome, now - timedelta(days=d, minutes=rng.randint(0, 900))))

    human = ("human", "bridge", "victim", "root")
    for e in net.edges.values():
        a, b = e["voucher"], e["vouchee"]
        na, nb = net.nodes[a], net.nodes[b]
        if na["cluster"] == nb["cluster"] and bonded(na["cluster"]):
            checks(a, b, rng.randint(3, 6), 0.93)
        elif na["group"] in human and nb["group"] in human:
            if rng.random() < 0.25:
                checks(a, b, rng.randint(1, 4), 0.9)
        elif na["group"] == "ai" and nb["group"] == "ai":
            if rng.random() < 0.35:
                checks(a, b, rng.randint(1, 3), 0.1, fail=rng.choice(["failed", "suspicious"]))
    return out


def _orient(net: DemoNetwork, rng: random.Random):
    """Choose who vouched for whom so every non-root has >= MIN_VOUCHES incoming vouches.
    Fixed edges (root adds, bridges, village attachments, the victim) keep their direction."""
    for e in net.edges.values():
        if not e["fixed"] and rng.random() < 0.5:
            e["voucher"], e["vouchee"] = e["vouchee"], e["voucher"]
        if not e["fixed"] and net.nodes[e["vouchee"]]["is_root"]:  # roots never need vouches
            e["voucher"], e["vouchee"] = e["vouchee"], e["voucher"]

    incident: dict[str, list[dict]] = {k: [] for k in net.nodes}
    for e in net.edges.values():
        incident[e["voucher"]].append(e)
        incident[e["vouchee"]].append(e)

    def augment(k: str, indeg: dict[str, int]) -> bool:
        """Find a path k -> a -> ... -> z of flippable vouches where z has a vouch to spare,
        then reverse it: k gains one vouch, z loses one, everyone in between is unchanged."""
        prev: dict[str, dict] = {}
        queue, seen = [k], {k}
        while queue:
            x = queue.pop(0)
            for e in incident[x]:
                y = e["vouchee"]
                if e["fixed"] or e["voucher"] != x or y in seen or net.nodes[y]["is_root"]:
                    continue
                prev[y] = e
                seen.add(y)
                if indeg[y] > MIN_VOUCHES:
                    while y != k:
                        e = prev[y]
                        e["voucher"], e["vouchee"] = y, e["voucher"]
                        y = e["vouchee"]
                    return True
                queue.append(y)
        return False

    indeg = net.in_degree()
    for k in [k for k in net.nodes if not net.nodes[k]["is_root"]]:
        while indeg[k] < MIN_VOUCHES and augment(k, indeg):
            indeg = net.in_degree()
    indeg = net.in_degree()
    bad = {k: d for k, d in indeg.items() if d < MIN_VOUCHES and not net.nodes[k]["is_root"]}
    if bad:
        raise RuntimeError(f"could not give every human {MIN_VOUCHES} vouches: {bad}")


if __name__ == "__main__":
    net = build()
    groups: dict[str, int] = {}
    for n in net.nodes.values():
        groups[n["group"]] = groups.get(n["group"], 0) + 1
    print(f"{len(net.nodes)} nodes, {len(net.edges)} vouches, groups: {groups}")
    indeg = net.in_degree()
    print("min vouches (non-root):", min(d for k, d in indeg.items() if not net.nodes[k]["is_root"]))
