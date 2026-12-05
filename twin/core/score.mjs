// The twin formula (alin.md, "Next, on the side", section 1).
// Per question, judging H1: m = H1 matched H2, p = H1 matched their own twin T1.
// It is one likelihood ratio (human vs AI), split into two halves:
//   S, the partner half:  α per match, δ per non-match (δ < 0), per partner floored at 0, times w
//                         (w = 1 if the partner is proven independently, else 0). S ≥ τ: proven human.
//   L, the twin half:     −β per twin hit, μ per twin miss (μ > 0). L ≤ −τ: AI.
// L is only ever used to flag someone, never to give credit, so a phone that lies about its twin
// ("never predicted") gains nothing: it falls back to the partner half alone.
// The floor at 0 per partner means no single partner (a griefer) can push you below zero.

export const DEFAULTS = {
  // answer model (also the source of α and β)
  a: 0.6,   // two real people who know each other match on a question
  c: 0.2,   // an AI (or a stranger) matches a real person
  b: 0.3,   // a real person's twin predicts their answer
  d: 0.8,   // the twin predicts an AI that answers from the person's data
  // decisions
  missRate: 0.05,     // real people the test may leave undecided or call AI
  falseAlarm: 0.05,   // AIs the test may call human
  questions: 5,
  // proof and blame
  k: 20,              // people one independent anchor can cover, through any chain (at a typical score)
  gamma: 0.5,         // blame kept per hop up the proof chain
  D: 3,               // hops blame travels
  blameLimit: 3,      // blame at which someone loses independent standing
  blameHalfLife: 26,  // evaluations (weeks) for blame to halve: honest slips fade, a farm keeps adding
  lambda: 1,          // how much blame lowers S
  cutoffRatio: 0.45,  // good standing on roots alone: ≥ 0.45 × the median (as in sybilrank.py)
  perPairCap: 2,      // failure events one partner can cause
  minChecks: 3,       // checks with a partner before their evidence counts (as BOND_CONFIRM_CHECKS)
  proveWindow: 20,    // weeks after joining to get proven; after that, not proven = called AI (until proven)
  broadFailPartners: 3, // failing with this many different partners (and half of all) makes you the suspect
};

export function weights(p = DEFAULTS) {
  return {
    alpha: Math.log(p.a / p.c),               // a match
    delta: Math.log((1 - p.a) / (1 - p.c)),   // a non-match (negative)
    beta: Math.log(p.d / p.b),                // a twin hit counts −β
    mu: Math.log((1 - p.b) / (1 - p.d)),      // a twin miss counts +μ
  };
}

export function threshold(p = DEFAULTS) {
  return Math.log((1 - p.missRate) / p.falseAlarm);
}

/** The partner half for one partner: matches and questions so far, floored at 0. */
export function partnerEvidence(matches, questions, wts) {
  return Math.max(0, wts.alpha * matches + wts.delta * (questions - matches));
}

/** The twin half: twin hits and questions so far. Only used to flag (L ≤ −τ). */
export function twinTest(hits, questions, wts) {
  return -wts.beta * hits + wts.mu * (questions - hits);
}

/** Per-question points for display: the partner part (times w) and the twin part. */
export function questionPoints(m, p, w, wts) {
  return { partner: w * (m ? wts.alpha : wts.delta), twin: p ? -wts.beta : wts.mu };
}

/** rows: [{ m, p }] for one check, judged from one side. */
export function checkPoints(rows, w, wts) {
  const points = rows.map((r) => questionPoints(r.m, r.p, w, wts));
  return {
    points,
    partner: points.reduce((s, x) => s + x.partner, 0),
    twin: points.reduce((s, x) => s + x.twin, 0),
  };
}

/** The four cases of the table, for labels. */
export function caseOf(m, p) {
  if (m && !p) return "human";
  if (!m && p) return "ai";
  return "none";
}

export function verdict(S, tau) {
  if (S >= tau) return "human";
  if (S <= -tau) return "ai";
  return "undecided";
}
