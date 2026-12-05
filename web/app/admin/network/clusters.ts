// Isolated clusters for the "Clusters" overlay, and the signals an admin can use to tell a real
// remote community (a village) from an AI ring.
//
// A cluster is a group that trust from the roots can't reach: SybilRank on the roots alone (the
// same algorithm as graph/sybilrank.py, run here without any human evidence seeds) puts it below
// the flagging cutoff. Villages and AI rings both look like that. What decides is proof that the
// people are human: bond checks passed over time (relationships proven, decision 9) or a passed
// re-verification. The other signals are hints for the admin, not a verdict.
import type { NetEdge, NetFlag, NetUser } from "./model";

const CUTOFF_RATIO = 0.45;   // same rule as sybilrank.py: below 45% of the median member's score
const MIN_SIZE = 3;          // same as MIN_CLUSTER_SIZE
const GRAPH_STATUSES = new Set(["member", "pending", "flagged"]);  // sybilrank.GRAPH_STATUSES
const BOND_MIN_PARTNERS = 2; // lib/bonds.ts: confirmed bonds with 2+ people = bond-verified
const PROVEN_RATIO = 0.5;    // like COMMUNITY_PASS_RATIO: half the group proven = a human community
const FAMILY = new Set(["mother", "father", "sibling", "grandparent", "aunt_uncle", "cousin", "partner"]);

export type Signals = {
  size: number;
  rootScore: number;         // average SybilRank score from the roots alone (1.0 = typical member)
  score: number;             // average stored score, with human evidence seeds
  density: number;           // share of possible pairs inside that vouch for each other
  activity: number;          // average app activity trust part (-30..20)
  activitySpread: number;    // standard deviation of that
  family: number;            // share of inside vouches that are family relations
  outsideVouches: number;    // vouches from outside into the group
  vouchers: number;          // distinct outsiders who vouched someone in
  perVoucher: number;        // members each of those let in, on average
  proven: number;            // members with confirmed bonds to BOND_MIN_PARTNERS+ people
  checksPassed: number;      // bond check days passed / failed on links inside the group
  checksFailed: number;
};
export type Lean = "human" | "ai" | "neutral";
export type Hint = { label: string; value: string; baseline: string; lean: Lean; why: string };
/** human: proven (bonds or re-verification) · flagged: under an active flag · watch: neither yet */
export type ClusterState = "human" | "flagged" | "watch";
export type Cluster = {
  id: string; label: string; members: string[]; signals: Signals; flag: NetFlag | null;
  hints: Hint[]; lean: Lean; leanText: string; state: ClusterState;
};

const median = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** SybilRank from the roots only: sybilrank.sybilrank without seeds (undirected, degree-normalized,
 *  ceil(log2 n) steps, scaled so the median member scores 1.0). */
export function rootsOnlyScore(users: NetUser[], edges: NetEdge[]): Map<string, number> {
  const nodes = users.filter((u) => GRAPH_STATUSES.has(u.status));
  const ids = new Set(nodes.map((u) => u.id));
  const adj = new Map<string, Set<string>>(nodes.map((u) => [u.id, new Set()]));
  for (const e of edges) {
    if (e.source === e.target || !ids.has(e.source) || !ids.has(e.target)) continue;
    adj.get(e.source)!.add(e.target);
    adj.get(e.target)!.add(e.source);
  }
  const roots = nodes.filter((u) => u.is_root);
  const n = nodes.length;
  if (!n || !roots.length) return new Map(nodes.map((u) => [u.id, 0]));
  let trust = new Map(nodes.map((u) => [u.id, 0]));
  for (const r of roots) trust.set(r.id, n / roots.length);
  for (let step = Math.ceil(Math.log2(Math.max(n, 2))); step > 0; step--) {
    const next = new Map(nodes.map((u) => [u.id, 0]));
    for (const [u, nb] of adj) {
      const t = trust.get(u)!;
      if (!nb.size) { next.set(u, next.get(u)! + t); continue; }
      for (const v of nb) next.set(v, next.get(v)! + t / nb.size);
    }
    trust = next;
  }
  const score = new Map(nodes.map((u) => [u.id, adj.get(u.id)!.size ? trust.get(u.id)! / adj.get(u.id)!.size : 0]));
  const scale = median(nodes.filter((u) => u.status === "member").map((u) => score.get(u.id)!).filter((s) => s > 0));
  if (scale > 0) for (const [k, s] of score) score.set(k, s / scale);
  return score;
}

export function findClusters(users: NetUser[], edges: NetEdge[], flags: NetFlag[]): { clusters: Cluster[]; baseline: Signals | null } {
  const live = users.filter((u) => u.status !== "removed");
  const byId = new Map(live.map((u) => [u.id, u]));
  const root = rootsOnlyScore(users, edges);
  const eff = (u: NetUser) => Math.max(0, (root.get(u.id) ?? 0) - u.trust_penalty);
  const graphUsers = live.filter((u) => GRAPH_STATUSES.has(u.status));
  const memberEff = graphUsers.filter((u) => u.status === "member").map(eff);
  if (memberEff.length === 0) return { clusters: [], baseline: null };
  const cutoff = CUTOFF_RATIO * median(memberEff);

  const candidates = new Set(graphUsers.filter((u) => !u.is_root && eff(u) < cutoff).map((u) => u.id));
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!byId.has(e.source) || !byId.has(e.target)) continue;
    for (const [a, b] of [[e.source, e.target], [e.target, e.source]]) {
      if (!adj.has(a)) adj.set(a, []);
      adj.get(a)!.push(b);
    }
  }
  const comps: string[][] = [];
  const seen = new Set<string>();
  for (const id of candidates) {
    if (seen.has(id)) continue;
    const comp: string[] = [];
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const x = stack.pop()!;
      comp.push(x);
      for (const y of adj.get(x) ?? []) if (candidates.has(y) && !seen.has(y)) { seen.add(y); stack.push(y); }
    }
    if (comp.length >= MIN_SIZE) comps.push(comp);
  }
  comps.sort((a, b) => b.length - a.length);

  const rest = live.filter((u) => !candidates.has(u.id) && !u.is_root).map((u) => u.id);
  const baseline = rest.length >= MIN_SIZE ? signalsOf(rest, byId, edges, root) : null;
  const clusters = comps.map((members, i): Cluster => {
    const signals = signalsOf(members, byId, edges, root);
    const set = new Set(members);
    const touching = flags.filter((f) => f.member_ids.some((m) => set.has(m)));
    const flag = touching.find((f) => f.status === "open" || f.status === "reverifying") ?? touching[0] ?? null;
    const hints = hintsFor(signals, baseline, flag, byId);
    const label = String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : "");
    const base = { id: `c${i}`, label, members, signals, flag, hints };
    const active = !!flag && (flag.status === "open" || flag.status === "reverifying");

    // what decides: proven bonds, then a finished re-verification
    if (signals.proven / signals.size >= PROVEN_RATIO) {
      return { ...base, lean: "human", state: "human", leanText: `Human: bonds proven (${signals.proven} of ${signals.size})` };
    }
    const reverify = hints.find((h) => h.label.startsWith("Re-verification"));
    if (reverify && reverify.lean === "human" && !active) {
      return { ...base, lean: "human", state: "human", leanText: `Human: passed re-verification (${reverify.value})` };
    }
    if (reverify && reverify.lean === "ai") {
      return { ...base, lean: "ai", state: active ? "flagged" : "watch", leanText: `AI: failed re-verification (${reverify.value})` };
    }
    const ai = hints.filter((h) => h.lean === "ai").length;
    const human = hints.filter((h) => h.lean === "human").length;
    const lean: Lean = ai > human ? "ai" : human > ai ? "human" : "neutral";
    const leanText = lean === "ai" ? `Leans AI-like (${ai} of ${hints.length} signals)`
      : lean === "human" ? `Leans human-like (${human} of ${hints.length} signals)` : "Mixed signals";
    return { ...base, lean, leanText, state: active ? "flagged" : "watch" };
  });
  return { clusters, baseline };
}

function signalsOf(ids: string[], byId: Map<string, NetUser>, edges: NetEdge[], root: Map<string, number>): Signals {
  const set = new Set(ids);
  let inside = 0, family = 0, outside = 0, passed = 0, failed = 0;
  const vouchers = new Set<string>();
  for (const e of edges) {
    if (!set.has(e.target) || !byId.has(e.source)) continue;
    if (set.has(e.source)) {
      inside++;
      if (FAMILY.has(e.relation)) family++;
      passed += e.bond?.passed ?? 0;
      failed += e.bond?.failed ?? 0;
    } else {
      outside++;
      vouchers.add(e.source);
    }
  }
  const people = ids.map((id) => byId.get(id)!);
  const act = people.map((u) => u.parts.activity);
  const mean = act.reduce((s, x) => s + x, 0) / act.length;
  const sd = Math.sqrt(act.reduce((s, x) => s + (x - mean) ** 2, 0) / act.length);
  return {
    size: ids.length,
    rootScore: ids.reduce((s, id) => s + (root.get(id) ?? 0), 0) / ids.length,
    score: people.reduce((s, u) => s + u.trust_score, 0) / ids.length,
    density: ids.length > 1 ? (2 * inside) / (ids.length * (ids.length - 1)) : 0,
    activity: mean, activitySpread: sd,
    family: inside ? family / inside : 0,
    outsideVouches: outside, vouchers: vouchers.size,
    perVoucher: vouchers.size ? outside / vouchers.size : 0,
    proven: people.filter((u) => (u.bonds ?? 0) >= BOND_MIN_PARTNERS).length,
    checksPassed: passed, checksFailed: failed,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (x: number, d = 1) => x.toFixed(d);

/** Transparent rules of thumb. Each says which way it leans and why. */
function hintsFor(s: Signals, base: Signals | null, flag: NetFlag | null, byId: Map<string, NetUser>): Hint[] {
  const b = base;
  const provenShare = s.proven / s.size;
  const checks = s.checksPassed + s.checksFailed;
  const lifted = s.score - s.rootScore > 0.1;
  const hints: Hint[] = [
    {
      label: "Network score (SybilRank)",
      value: `${num(s.rootScore, 2)} from the roots${lifted ? ` · ${num(s.score, 2)} with human evidence` : ""}`,
      baseline: b ? num(b.rootScore, 2) : "1.00", lean: "neutral",
      why: lifted
        ? "Low from the roots alone: they sit behind a narrow way in. Their own proof of being human plants trust inside the group, which lifts them."
        : "Low for both villages and AI rings: trust from the roots can't get through a narrow way in. This is why the group was found, not what it is.",
    },
    {
      label: "Bond checks",
      value: checks ? `${s.proven} of ${s.size} proven · ${s.checksPassed} of ${checks} checks passed` : "Not checked yet",
      baseline: b ? `${pct(b.proven / b.size)} proven` : "",
      lean: provenShare >= PROVEN_RATIO ? "human" : checks >= 3 && s.checksPassed / checks < 0.5 ? "ai" : "neutral",
      why: provenShare >= PROVEN_RATIO
        ? "Linked pairs answered the same questions about their shared life at random times, months apart, and matched. This decides: the bonds are real, so the people are."
        : checks >= 3 && s.checksPassed / checks < 0.5
          ? "They tried bond checks and mostly failed: the answers didn't match a shared life, or were copied from each other."
          : checks ? "Some checks passed, but not enough bonds are proven yet (3 passes over at least a month, with 2 or more people)."
          : "No bond checks inside this group yet. Checks come at random times; until enough pass, re-verification decides.",
    },
    {
      label: "App activity",
      value: `${num(s.activity)} ± ${num(s.activitySpread)}`, baseline: b ? `${num(b.activity)} ± ${num(b.activitySpread)}` : "",
      lean: s.activity >= 15 && s.activitySpread <= 2 ? "ai" : s.activity <= 5 ? "human" : "neutral",
      why: s.activity >= 15 && s.activitySpread <= 2
        ? "Everyone maxes out app activity, all about the same: what farmed accounts look like. Real groups vary a lot."
        : s.activity <= 5 ? "Barely online and uneven, like a remote community. Nothing here is being farmed."
        : "Ordinary amount and spread.",
    },
    {
      label: "Family ties inside",
      value: pct(s.family), baseline: b ? pct(b.family) : "",
      lean: s.family >= 0.6 ? "human" : s.family <= 0.3 ? "ai" : "neutral",
      why: s.family >= 0.6
        ? "Mostly family relations (sibling, cousin, grandparent...), as in a village. Weak on its own: relations are self-declared."
        : s.family <= 0.3 ? "Few family relations, mostly friend/coworker. Weak on its own: relations are self-declared."
        : "A normal mix of relations.",
    },
    {
      label: "Way in",
      value: `${s.outsideVouches} vouch${s.outsideVouches === 1 ? "" : "es"} from ${s.vouchers} outsider${s.vouchers === 1 ? "" : "s"}`,
      baseline: "",
      lean: s.perVoucher >= 2 ? "ai" : s.perVoucher > 0 && s.vouchers >= 2 ? "human" : "neutral",
      why: s.perVoucher >= 2
        ? `Each outsider let in about ${num(s.perVoucher)} members: someone vouching for several strangers at once.`
        : s.perVoucher > 0 && s.vouchers >= 2 ? "Separate outsiders each know one member, like relatives in another town."
        : "Only one way in.",
    },
  ];
  if (flag && flag.status !== "open") {
    const members = flag.member_ids.map((id) => byId.get(id)).filter(Boolean) as NetUser[];
    const passed = members.filter((m) => m.status === "member" || m.status === "pending").length;
    const total = flag.member_ids.length;
    hints.push({
      label: "Re-verification (decides)",
      value: `${passed} of ${total} passed`, baseline: "",
      lean: passed / total >= 0.5 ? "human" : flag.status === "confirmed_fake" ? "ai" : "neutral",
      why: "A real person can pass a challenge with people who know them; an AI account can't.",
    });
  }
  return hints;
}
