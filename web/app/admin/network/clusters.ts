// Low-trust clusters for the "Clusters" overlay, and the signals an admin can use to tell an
// isolated human community (a remote village) from an AI ring.
//
// SybilRank only says "isolated": both kinds sit behind a narrow way in and score near 0. That's
// why a flag asks people to re-verify instead of removing them. The signals here are hints for
// the admin (which flag to look at first, what to expect), not a verdict.
import type { NetEdge, NetFlag, NetUser } from "./model";

const CUTOFF_RATIO = 0.45;   // same rule as sybilrank.py: below 45% of the median member's score
const MIN_SIZE = 3;          // same as MIN_CLUSTER_SIZE
const FAMILY = new Set(["mother", "father", "sibling", "grandparent", "aunt_uncle", "cousin", "partner"]);

export type Signals = {
  size: number;
  score: number;             // average SybilRank score (1.0 = typical member)
  density: number;           // share of possible pairs inside that vouch for each other
  activity: number;          // average app activity trust part (-30..20)
  activitySpread: number;    // standard deviation of that
  family: number;            // share of inside vouches that are family relations
  outsideVouches: number;    // vouches from outside into the group
  vouchers: number;          // distinct outsiders who vouched someone in
  perVoucher: number;        // members each of those let in, on average
};
export type Lean = "human" | "ai" | "neutral";
export type Hint = { label: string; value: string; baseline: string; lean: Lean; why: string };
export type Cluster = {
  id: string; label: string; members: string[]; signals: Signals; flag: NetFlag | null;
  hints: Hint[]; lean: Lean; leanText: string;
};

export function findClusters(users: NetUser[], edges: NetEdge[], flags: NetFlag[]): { clusters: Cluster[]; baseline: Signals | null } {
  const live = users.filter((u) => u.status !== "removed");
  const byId = new Map(live.map((u) => [u.id, u]));
  const eff = (u: NetUser) => Math.max(0, u.trust_score - u.trust_penalty);
  const memberEff = live.filter((u) => u.status === "member").map(eff).sort((a, b) => a - b);
  if (memberEff.length === 0) return { clusters: [], baseline: null };
  const cutoff = CUTOFF_RATIO * memberEff[Math.floor(memberEff.length / 2)];

  const candidates = new Set(live.filter((u) => !u.is_root && eff(u) < cutoff).map((u) => u.id));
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
  const baseline = rest.length >= MIN_SIZE ? signalsOf(rest, byId, edges) : null;
  const clusters = comps.map((members, i) => {
    const signals = signalsOf(members, byId, edges);
    const set = new Set(members);
    const touching = flags.filter((f) => f.member_ids.some((m) => set.has(m)));
    const flag = touching.find((f) => f.status === "open" || f.status === "reverifying") ?? touching[0] ?? null;
    const hints = hintsFor(signals, baseline, flag, byId);
    const ai = hints.filter((h) => h.lean === "ai").length;
    const human = hints.filter((h) => h.lean === "human").length;
    const lean: Lean = ai > human ? "ai" : human > ai ? "human" : "neutral";
    const leanText = lean === "ai" ? `Leans AI-like (${ai} of ${hints.length} signals)`
      : lean === "human" ? `Leans human-like (${human} of ${hints.length} signals)` : "Mixed signals";
    return { id: `c${i}`, label: String.fromCharCode(65 + (i % 26)) + (i >= 26 ? Math.floor(i / 26) : ""), members, signals, flag, hints, lean, leanText };
  });
  return { clusters, baseline };
}

function signalsOf(ids: string[], byId: Map<string, NetUser>, edges: NetEdge[]): Signals {
  const set = new Set(ids);
  let inside = 0, family = 0, outside = 0;
  const vouchers = new Set<string>();
  for (const e of edges) {
    if (!set.has(e.target) || !byId.has(e.source)) continue;
    if (set.has(e.source)) {
      inside++;
      if (FAMILY.has(e.relation)) family++;
    } else {
      outside++;
      vouchers.add(e.source);
    }
  }
  const act = ids.map((id) => byId.get(id)!.parts.activity);
  const mean = act.reduce((s, x) => s + x, 0) / act.length;
  const sd = Math.sqrt(act.reduce((s, x) => s + (x - mean) ** 2, 0) / act.length);
  return {
    size: ids.length,
    score: ids.reduce((s, id) => s + byId.get(id)!.trust_score, 0) / ids.length,
    density: ids.length > 1 ? (2 * inside) / (ids.length * (ids.length - 1)) : 0,
    activity: mean, activitySpread: sd,
    family: inside ? family / inside : 0,
    outsideVouches: outside, vouchers: vouchers.size,
    perVoucher: vouchers.size ? outside / vouchers.size : 0,
  };
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const num = (x: number, d = 1) => x.toFixed(d);

/** Transparent rules of thumb. Each says which way it leans and why. */
function hintsFor(s: Signals, base: Signals | null, flag: NetFlag | null, byId: Map<string, NetUser>): Hint[] {
  const b = base;
  const hints: Hint[] = [
    {
      label: "Network score (SybilRank)",
      value: num(s.score, 2), baseline: b ? num(b.score, 2) : "1.00", lean: "neutral",
      why: "Low for both villages and AI rings: trust from the roots can't get through a narrow way in. This is why the group was found, not what it is.",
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
      value: `${s.outsideVouches} vouches from ${s.vouchers} outsider${s.vouchers === 1 ? "" : "s"}`,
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
      why: "The deciding signal: a real person can pass a challenge with people who know them; an AI account can't.",
    });
  }
  return hints;
}
