// Proof and blame over the network (alin.md, "Next, on the side", sections 2 and 3).
// Run in batches: evaluate() reads the evidence gathered so far and the previous state, never live.
import { DEFAULTS, partnerEvidence, threshold, twinTest, weights } from "./score.mjs";
import { pairKey } from "./world.mjs";

const median = (xs) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** SybilRank from the roots only (same as web/app/admin/network/clusters.ts rootsOnlyScore). Median = 1.0. */
export function rootsOnly(people, adj) {
  const n = people.length;
  const roots = people.filter((p) => p.root);
  let trust = new Map(people.map((p) => [p.id, 0]));
  if (!n || !roots.length) return trust;
  for (const r of roots) trust.set(r.id, n / roots.length);
  for (let step = Math.ceil(Math.log2(Math.max(n, 2))); step > 0; step--) {
    const next = new Map(people.map((p) => [p.id, 0]));
    for (const p of people) {
      const nb = adj.get(p.id), t = trust.get(p.id);
      if (!nb.size) { next.set(p.id, next.get(p.id) + t); continue; }
      for (const v of nb) next.set(v, next.get(v) + t / nb.size);
    }
    trust = next;
  }
  const score = new Map(people.map((p) => [p.id, adj.get(p.id).size ? trust.get(p.id) / adj.get(p.id).size : 0]));
  const scale = median([...score.values()].filter((s) => s > 0));
  if (scale > 0) for (const [k, s] of score) score.set(k, s / scale);
  return score;
}

/**
 * Support: evidence from independent partners, other than `except`. Decides whose word counts when a
 * check fails, and whether someone in good standing on roots alone is really independent.
 */
function support(x, except, ev, prev, adj, wts, params) {
  if (!prev) return 0;
  let s = 0;
  for (const j of adj.get(x)) {
    if (j === except || prev.status.get(j) !== "independent") continue;
    const pair = ev.pairs.get(pairKey(x, j));
    if (pair && pair.checks >= params.minChecks) s += partnerEvidence(pair.matches, pair.questions, wts);
  }
  return s;
}

/**
 * Failure events per person, from the evidence and the previous state.
 *   - the twin test calls them AI (L ≤ −τ): weight blameLimit, enough to cost them their standing.
 *     They cause this themselves: their partner can't.
 *   - upheld app reports
 *   - failed checks (no match at all): blamed on the side with less support from independent people
 *     (if the other side has at least τ), at most perPairCap per partner
 *   - failing with many different partners (and at least half of them) makes you the suspect: those
 *     failures count against you, and none of them count against your partners (griefer protection)
 */
export function failureEvents(ev, prev, params, L, tau, adj, wts) {
  const events = new Map();
  const bump = (id, n, why) => {
    if (n <= 0) return;
    const e = events.get(id) ?? { total: 0, why: {} };
    e.total += n; e.why[why] = (e.why[why] ?? 0) + n;
    events.set(id, e);
  };
  for (const [id, l] of L) if (l <= -tau) bump(id, params.blameLimit, "twin");
  for (const [id, n] of ev.reports) bump(id, n, "report");

  const failedWith = new Map(), checkedWith = new Map();
  for (const pair of ev.pairs.values()) {
    for (const [x, y] of [[pair.a, pair.b], [pair.b, pair.a]]) {
      if (!checkedWith.has(x)) checkedWith.set(x, new Set());
      checkedWith.get(x).add(y);
      if (pair.fails > 0) {
        if (!failedWith.has(x)) failedWith.set(x, new Set());
        failedWith.get(x).add(y);
      }
    }
  }
  const suspects = new Set();
  for (const [x, f] of failedWith) {
    if (f.size >= params.broadFailPartners && f.size / checkedWith.get(x).size >= 0.5) {
      suspects.add(x);
      bump(x, f.size, "broad");
    }
  }
  for (const pair of ev.pairs.values()) {
    if (!pair.fails || suspects.has(pair.a) || suspects.has(pair.b)) continue;
    const sa = support(pair.a, pair.b, ev, prev, adj, wts, params), sb = support(pair.b, pair.a, ev, prev, adj, wts, params);
    const n = Math.min(pair.fails, params.perPairCap);
    if (sa > sb && sa >= tau) bump(pair.b, n, "failed");
    else if (sb > sa && sb >= tau) bump(pair.a, n, "failed");
  }
  return { events, suspects };
}

/**
 * Blame: each new event of weight f at x adds f · γ^d to everyone d hops up x's proof chain (d = 0 is x).
 * Blame is a running total: it stays after the chain breaks, so whoever supported a fake keeps it.
 * It fades with a half-life, so honest slips (a stray report, a bad day) don't add up forever.
 * events: Map(id → { total }), the totals so far; prevTotals: the totals at the last evaluation.
 */
export function propagateBlame(events, prevTotals, provers, prevBlame, params) {
  const keep = 0.5 ** (1 / params.blameHalfLife);
  const blame = new Map([...(prevBlame ?? [])].map(([id, v]) => [id, v * keep]));
  for (const [x, e] of events) {
    const fresh = e.total - (prevTotals?.get(x)?.total ?? 0);
    if (fresh <= 0) continue;
    const seen = new Set([x]);
    let frontier = [x];
    for (let d = 0; d <= params.D && frontier.length; d++) {
      const add = fresh * params.gamma ** d;
      for (const y of frontier) blame.set(y, (blame.get(y) ?? 0) + add);
      const next = [];
      for (const y of frontier) for (const z of provers.get(y) ?? []) if (!seen.has(z)) { seen.add(z); next.push(z); }
      frontier = next;
    }
  }
  return blame;
}

/**
 * One batch evaluation.
 * ev: { pairs: Map(pairKey → { a, b, matches, questions, checks, fails }),
 *       twin: Map(id → { hits, questions }) (as the person's phone reported), reports: Map(id → n) }
 * prev: the previous evaluate() result (or null).
 * week: only people who joined by this week take part.
 *
 * Every person who has joined ends up in one of four states:
 *   independent  good standing on roots alone (and not failing their checks)
 *   proven       proven by bond checks with proven people
 *   checking     not proven yet, still inside proveWindow weeks since joining
 *   ai           the twin test says AI, or blame reached the limit, or not proven within proveWindow
 * Proof can still come later: someone called AI who then gets proven is human again (re-verification).
 */
export function evaluate(world, ev, prev, params = DEFAULTS, week = Infinity) {
  const people = world.people.filter((p) => (p.joined ?? 0) <= week);
  const activeIds = new Set(people.map((p) => p.id));
  const adj = new Map(people.map((p) => [p.id, new Set([...world.adj.get(p.id)].filter((j) => activeIds.has(j)))]));
  const wts = weights(params), tau = threshold(params);
  const root = rootsOnly(people, adj);
  const cutoff = params.cutoffRatio * median([...root.values()].filter((s) => s > 0));
  const L = new Map(people.map((p) => {
    const t = ev.twin.get(p.id);
    return [p.id, t ? twinTest(t.hits, t.questions, wts) : 0];
  }));

  const { events, suspects } = failureEvents(ev, prev, params, L, tau, adj, wts);
  const blame = propagateBlame(events, prev?.events, prev?.provers ?? new Map(), prev?.blame, params);
  const b = (id) => blame.get(id) ?? 0;
  // Someone at the blame limit can't lend proof to anyone, even if they're proven themselves.
  const canProve = (id) => b(id) < params.blameLimit;

  // Independent: good standing on roots alone, under the blame limit, and (except roots) enough checks
  // with independent people that aren't failing (support > 0). Everyone starts out checking: an account
  // that only got its score from sitting next to a real person never gets past this.
  const matured = (x) => [...adj.get(x)].some((j) => prev?.status.get(j) === "independent" && (ev.pairs.get(pairKey(x, j))?.checks ?? 0) >= params.minChecks);
  const goodStanding = new Set(people.filter((p) => root.get(p.id) >= cutoff).map((p) => p.id));
  const independent = new Set([...goodStanding].filter((id) => b(id) < params.blameLimit
    && (world.byId.get(id).root || (matured(id) && support(id, null, ev, prev, adj, wts, params) > 0))));
  const demoted = new Set([...goodStanding].filter((id) => !independent.has(id)));

  // Proof spreads out from independent people over passed checks.
  // Each independent anchor covers at most its budget of people in total, through any chain. The budget
  // grows with how firmly they're in good standing: k at a typical member's score (1.0) or for a root,
  // almost nothing just above the cutoff (where accounts next to an attack edge leak to).
  const anchors = new Map([...independent].map((id) => [id, new Set([id])]));
  const provers = new Map();
  const firmness = (id) => (world.byId.get(id).root ? 1 : Math.min(1, Math.max(0, (root.get(id) - cutoff) / (1 - cutoff))));
  // Newcomers can be in good standing straight away, but lend proof only once their own checks with
  // independent people have matured (an account that just joined next to a real person scores high
  // before any check has happened).
  const budget = new Map([...independent].map((id) => [id, world.byId.get(id).root || matured(id) ? Math.round(params.k * firmness(id)) : 0]));
  // the partner half from one partner (floored at 0, so no partner can push you below zero)
  const fromPartner = (x, j) => {
    const pair = ev.pairs.get(pairKey(x, j));
    return pair && pair.checks >= params.minChecks ? partnerEvidence(pair.matches, pair.questions, wts) : 0;
  };
  const isAi = (x) => L.get(x) <= -tau;
  const hasBudget = (j) => canProve(j) && [...anchors.get(j)].some((a) => budget.get(a) > 0);
  const proofFrom = (x, usable) => usable.reduce((s, j) => s + fromPartner(x, j), 0) - params.lambda * b(x);
  for (let changed = true; changed;) {
    changed = false;
    const candidates = [];
    for (const p of people) {
      if (anchors.has(p.id) || isAi(p.id)) continue;
      const usable = [...adj.get(p.id)].filter((j) => anchors.has(j) && fromPartner(p.id, j) > 0 && hasBudget(j));
      if (!usable.length) continue;
      const S = proofFrom(p.id, usable);
      if (S >= tau) candidates.push({ id: p.id, usable, S });
    }
    candidates.sort((x, y) => y.S - x.S || (x.id < y.id ? -1 : 1));
    for (const c of candidates) {
      const usable = c.usable.filter(hasBudget);
      if (!usable.length) continue; // budgets ran out earlier in this pass
      if (proofFrom(c.id, usable) < tau) continue;
      const mine = new Set();
      for (const j of usable) for (const a of anchors.get(j)) if (budget.get(a) > 0) mine.add(a);
      for (const a of mine) budget.set(a, budget.get(a) - 1);
      anchors.set(c.id, mine);
      provers.set(c.id, usable);
      changed = true;
    }
  }

  // Final S for everyone: evidence only from proven partners (w = 1), minus blame.
  const S = new Map(), status = new Map(), aiReason = new Map();
  for (const p of world.people) {
    if (!activeIds.has(p.id)) { S.set(p.id, 0); L.set(p.id, 0); root.set(p.id, 0); status.set(p.id, "absent"); continue; }
    let s = -params.lambda * b(p.id);
    for (const j of adj.get(p.id)) if (anchors.has(j)) s += fromPartner(p.id, j);
    S.set(p.id, s);
    let st;
    if (isAi(p.id)) { st = "ai"; aiReason.set(p.id, "twin"); }
    else if (independent.has(p.id)) st = "independent";
    else if (provers.has(p.id)) st = "proven";
    else if (b(p.id) >= params.blameLimit) { st = "ai"; aiReason.set(p.id, "blame"); }
    else if (week - (p.joined ?? 0) >= params.proveWindow) { st = "ai"; aiReason.set(p.id, "timeout"); }
    else st = "checking";
    status.set(p.id, st);
  }
  return { root, cutoff, status, aiReason, S, L, blame, events, suspects, provers, anchors, demoted, budget, tau, wts };
}
