// Alin's network defense (graph/sybilrank.py + web/lib/defense.ts), ported to the collection site.
// Same algorithm and tuning, so the site flags what his script would flag on the same network.
//
// SybilRank (Cao et al., NSDI 2012): trust starts at the roots and spreads along vouches for only
// ceil(log2(n)) steps. Walks don't have time to cross a narrow bridge into a fake cluster, so the
// cluster ends up with very little trust.

// --- tuning (copied from Alin: graph/sybilrank.py and web/lib/defense.ts) -----------------------
export const CUTOFF_RATIO = 0.45;            // candidate if effective trust < 45% of the median member's
export const MIN_CLUSTER_SIZE = 3;           // lone low-trust nodes are usually newcomers: ignore them
export const REFLAG_COOLDOWN_DAYS = 30;      // people who passed re-verification aren't flagged again for this long
export const TRUST_PENALTY_PER_STRIKE = 0.2; // trust is scaled so a median member scores 1.0
export const STRIKES_TO_RESTRICT = 2;
export const BRIDGE_MIN_FAKE_RATIO = 0.5;    // bridge rule only for flags that turned out mostly fake

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** Undirected graph: a vouch is a relationship. nodes: ids; edges: [a, b] pairs (duplicates ignored). */
export function buildGraph(nodes, edges) {
  const adj = new Map(nodes.map((id) => [id, new Set()]));
  for (const [a, b] of edges) {
    if (a !== b && adj.has(a) && adj.has(b)) { adj.get(a).add(b); adj.get(b).add(a); }
  }
  return adj;
}

/** Degree-normalized trust after `steps` rounds of power iteration (early termination).
 *  Scaled so the median member scores 1.0. `isMember(id)` picks who counts for the median. */
export function sybilrank(adj, roots, isMember, steps) {
  const n = adj.size;
  if (n === 0) return {};
  roots = roots.filter((r) => adj.has(r));
  if (!roots.length) throw new Error("No roots in the graph: SybilRank needs at least one trusted seed.");
  steps = steps || Math.ceil(Math.log2(Math.max(n, 2)));
  let trust = new Map([...adj.keys()].map((v) => [v, 0]));
  for (const r of roots) trust.set(r, n / roots.length);
  for (let i = 0; i < steps; i++) {
    const next = new Map([...adj.keys()].map((v) => [v, 0]));
    for (const [u, nb] of adj) {
      if (nb.size === 0) { next.set(u, next.get(u) + trust.get(u)); continue; }
      const share = trust.get(u) / nb.size;
      for (const v of nb) next.set(v, next.get(v) + share);
    }
    trust = next;
  }
  const score = {};
  for (const [v, nb] of adj) score[v] = nb.size ? trust.get(v) / nb.size : 0;
  const scale = median(Object.keys(score).filter((v) => isMember(v) && score[v] > 0).map((v) => score[v]));
  if (scale > 0) for (const v in score) score[v] /= scale;
  return score;
}

/** Low-trust connected groups of >= MIN_CLUSTER_SIZE, with the outsiders who vouched them in.
 *  vouches: [{voucher, vouchee}]. exempt: roots, people under an active flag, recent passes. */
export function findSuspiciousClusters(adj, score, vouches, { exempt, penalty, isMember, isRoot }) {
  const eff = {};
  for (const v of adj.keys()) eff[v] = Math.max(0, (score[v] ?? 0) - (penalty(v) ?? 0));
  const cutoff = CUTOFF_RATIO * median([...adj.keys()].filter(isMember).map((v) => eff[v]));
  const candidates = new Set([...adj.keys()].filter((v) => eff[v] < cutoff && !exempt.has(v) && !isRoot(v)));
  const seen = new Set(), clusters = [];
  for (const start of candidates) {
    if (seen.has(start)) continue;
    const comp = [], stack = [start];
    seen.add(start);
    while (stack.length) {
      const u = stack.pop(); comp.push(u);
      for (const v of adj.get(u)) if (candidates.has(v) && !seen.has(v)) { seen.add(v); stack.push(v); }
    }
    if (comp.length < MIN_CLUSTER_SIZE) continue;
    const inComp = new Set(comp);
    const bridges = [...new Set(vouches.filter((x) => inComp.has(x.vouchee) && !inComp.has(x.voucher) && adj.has(x.voucher)).map((x) => x.voucher))].sort();
    clusters.push({ memberIds: comp.sort(), bridgeIds: bridges, avgTrust: comp.reduce((s, v) => s + (score[v] ?? 0), 0) / comp.length });
  }
  clusters.sort((a, b) => a.avgTrust - b.avgTrust);
  return { clusters, cutoff };
}
