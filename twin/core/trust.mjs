// What apps see: the gateway's trust and risk for one simulated person (used by stage.html and core/worlds.mjs).
// Trust is web/lib/risk.ts's formula (same parts, same constants), plus one proposed part, "checks":
//   vouches  0..50   who vouches for you, each counted by the voucher's own network score
//   network  0..30   SybilRank from the roots. People proven by bond checks count as a typical member
//                    (1.0): that's what the human-evidence seeds give a proven hamlet (graph/README.md)
//   checks  -40..20  PROPOSED: passed random checks earn up to +20 (the partner half S, full at 4τ);
//                    each failure blamed on you costs 10 (like an upheld abuse report) and fades with
//                    the blame's half-life. The twin calling you AI is 3 failures at once.
// Risk = 100 - trust; called AI = under review, risk at least 80 (RISK_FLAGGED_MIN). App activity isn't simulated.
// After pruning (web/lib/defense.ts): removed = not human, risk 100. Everyone who vouched for a removed account
// gets a strike: +10 risk and 0.2 off their network score; 2 strikes and they can't vouch (+15 risk).
import { threshold } from "./score.mjs";

export const TRUST = {
  vouchesMax: 50, vouchFull: 8, voucherFull: 0.8, networkMax: 30, networkFull: 1.2, checksMax: 20, checksMin: -40,
  perFailure: 10, flaggedMin: 80, perStrike: 10, strikePenalty: 0.2, restrictAt: 2, restricted: 15, reverifyHours: 48, vouchesRequired: 5,
  // the risk bands apps get (web/lib/risk.ts): low below 45, medium below 70, high from 70
  medium: 45, high: 70,
};
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
export const band = (risk) => (risk >= TRUST.high ? "high" : risk >= TRUST.medium ? "medium" : "low");

/** Trust for everyone in one simulated run: view(id, snapshot, pruned) and the end-of-year pruning. */
export function makeTrust(world, run) {
  const tau = threshold(run.params), last = run.timeline[run.timeline.length - 1];
  let pr = null;
  // Pruning at the end of the year: the farm accounts called AI can't re-verify (no real member outside the
  // farm knows them), so they're removed. Real people called AI (the griefer, the person an AI answered for)
  // can re-verify themselves, so they stay under review here.
  const pruning = () => {
    if (pr) return pr;
    const removed = new Set(world.people.filter((p) => p.group === "farm" && last.status[p.id] === "ai").map((p) => p.id));
    const strikes = new Map();
    for (const id of removed) for (const j of world.adj.get(id)) if (!removed.has(j)) strikes.set(j, (strikes.get(j) ?? 0) + 1);
    return (pr = { removed, strikes });
  };
  const view = (id, s, pruned = false) => {
    const p = world.byId.get(id), st = s.status[id];
    if (st === "absent") return null;
    if (pruned && pruning().removed.has(id)) return { trust: 0, risk: 100, review: false, removed: true, strikes: 0 };
    const review = st === "ai", strikes = pruned ? pruning().strikes.get(id) ?? 0 : 0;
    if (p.root) return { trust: 100, risk: review ? TRUST.flaggedMin : 0, review, strikes };
    const score = (j) => (s.status[j] === "proven" ? Math.max(s.root[j], 1) : s.root[j]);
    const vw = [...world.adj.get(id)].filter((j) => s.status[j] !== "absent" && !(pruned && pruning().removed.has(j)))
      .reduce((t, j) => t + (world.byId.get(j).root ? 1 : clamp(score(j) / TRUST.voucherFull, 0, 1)), 0);
    const vouches = TRUST.vouchesMax * clamp(vw / TRUST.vouchFull, 0, 1);
    const network = TRUST.networkMax * clamp((score(id) - TRUST.strikePenalty * strikes) / TRUST.networkFull, 0, 1);
    const evidence = s.S[id] + s.blame[id] * run.params.lambda;  // S has blame taken off already: add it back, then charge per failure
    const checks = clamp(TRUST.checksMax * clamp(evidence / (4 * tau), 0, 1) - TRUST.perFailure * s.blame[id], TRUST.checksMin, TRUST.checksMax);
    const trust = Math.round(clamp(vouches + network + checks, 0, 100));
    let risk = 100 - trust + TRUST.perStrike * strikes + (strikes >= TRUST.restrictAt ? TRUST.restricted : 0);
    if (review) risk = Math.max(TRUST.flaggedMin, risk);
    return { trust, risk: Math.round(clamp(risk, 0, 100)), review, strikes };
  };
  return { tau, pruning, view };
}

/** Who someone is, for the end-of-year tally: a real person, a real account that cheats, or a fake account. */
export function side(p) {
  if (p.group === "farm" || p.kind === "bot") return "fake";
  if (p.kind === "accomplice" || p.kind === "griefer" || p.kind === "aiForHuman") return "cheat";
  return "real";
}

/** Everyone's answer from the gateway at the end of the year, after pruning. */
export function endOfYear(world, run) {
  const t = makeTrust(world, run), last = run.timeline[run.timeline.length - 1];
  return world.people.map((p) => ({ id: p.id, side: side(p), kind: p.kind, root: Boolean(p.root), v: t.view(p.id, last, true) })).filter((x) => x.v);
}
