// Runs the world forward in rounds (think: weeks). Each round: evaluate in a batch, then random-time
// bond checks and app reports. The answers are modelled with probabilities, not written by an AI.
import { makeRng } from "./rng.mjs";
import { DEFAULTS, checkPoints, weights } from "./score.mjs";
import { evaluate } from "./network.mjs";
import { pairKey } from "./world.mjs";

export const SIM_DEFAULTS = {
  rounds: 52,
  checkChance: 0.5,   // chance each person starts a check in a round
  crossBias: 0.5,     // chance the scheduler prefers a link that leaves the person's group
  reports: true,      // farm accounts act on real people in apps, and some get reported
  reportChance: 0.1,  // per farm account per round
  humanReportChance: 0.003,
  script: 0.9,        // farm accounts match each other (same operator)
  story: 0.85,        // an accomplice and a farm account match (made-up story)
  griefMatch: 0.02,   // a griefer answers wrong on purpose
  griefTwin: 0.05,
  storyTwin: 0.05,    // an accomplice's own twin doesn't predict a made-up story
  keepChecks: 600,
};

/** How likely the two answers match on one question. */
function matchChance(pi, pj, type, P) {
  if (pi.kind === "griefer" || pj.kind === "griefer") return P.griefMatch;
  if (type === "script") return P.script;
  if (type === "story") return P.story;
  if (type === "fake") return P.c;
  if (pi.kind === "aiForHuman" || pj.kind === "aiForHuman") return P.c;
  return P.a;
}

/** How likely a person's own twin predicts their answer, as their phone reports it. */
function twinChance(p, type, P) {
  if (p.kind === "bot") return 0;            // the farm controls the phone: it reports "never predicted"
  if (p.kind === "aiForHuman") return P.d;   // honest phone, AI answering from the person's data
  if (p.kind === "griefer") return P.griefTwin;
  if (type === "story") return P.storyTwin;
  return P.b;
}

export function simulate(world, options = {}) {
  const P = { ...DEFAULTS, ...SIM_DEFAULTS, ...options };
  const rng = makeRng((world.options.seed ?? 1) * 7919 + 13);
  const wts = weights(P);
  const ev = { pairs: new Map(), twin: new Map(), reports: new Map() };
  const inc = (m, id, n = 1) => m.set(id, (m.get(id) ?? 0) + n);
  const checks = [];
  const timeline = [];
  let state = null;

  const groupOf = (id) => world.byId.get(id).group;
  const joined = (id, round) => (world.byId.get(id).joined ?? 0) <= round;
  const pickPartner = (p, round) => {
    const nb = [...world.adj.get(p.id)].filter((j) => joined(j, round));
    if (!nb.length) return null;
    const out = nb.filter((j) => groupOf(j) !== p.group);
    return out.length && rng.chance(P.crossBias) ? rng.pick(out) : rng.pick(nb);
  };

  for (let round = 0; round <= P.rounds; round++) {
    state = evaluate(world, ev, state, P, round);
    timeline.push(snapshot(world, state, round));
    if (round === P.rounds) break;

    for (const p of world.people) {
      if (!joined(p.id, round) || !rng.chance(P.checkChance)) continue;
      const jId = pickPartner(p, round);
      if (!jId) continue;
      const q = world.byId.get(jId), key = pairKey(p.id, jId), type = world.linkType.get(key);
      const mc = matchChance(p, q, type, P), tp = twinChance(p, type, P), tq = twinChance(q, type, P);
      const rows = [];
      for (let i = 0; i < P.questions; i++) rows.push({ m: rng.chance(mc), p1: rng.chance(tp), p2: rng.chance(tq) });
      const matches = rows.filter((r) => r.m).length;
      const pair = ev.pairs.get(key) ?? { a: p.id, b: jId, matches: 0, questions: 0, checks: 0, fails: 0 };
      pair.matches += matches; pair.questions += rows.length; pair.checks += 1; if (!matches) pair.fails += 1;
      ev.pairs.set(key, pair);
      for (const [id, k] of [[p.id, "p1"], [jId, "p2"]]) {
        const t = ev.twin.get(id) ?? { hits: 0, questions: 0 };
        t.hits += rows.filter((r) => r[k]).length; t.questions += rows.length;
        ev.twin.set(id, t);
      }
      const w = (id) => (state.anchors.has(id) ? 1 : 0);
      checks.push({
        round, a: p.id, b: jId, type, rows, wA: w(jId), wB: w(p.id),
        pointsA: checkPoints(rows.map((r) => ({ m: r.m, p: r.p1 })), w(jId), wts),
        pointsB: checkPoints(rows.map((r) => ({ m: r.m, p: r.p2 })), w(p.id), wts),
      });
      if (checks.length > P.keepChecks) checks.shift();
    }
    if (P.reports) for (const p of world.people) {
      if (!joined(p.id, round)) continue;
      const chance = p.kind === "bot" ? P.reportChance : P.humanReportChance;
      if (rng.chance(chance)) inc(ev.reports, p.id);
    }
  }
  return { params: P, timeline, checks, final: state, evidence: ev };
}

function snapshot(world, state, round) {
  const groups = {};
  for (const p of world.people) {
    const g = (groups[p.group] ??= { total: 0, independent: 0, proven: 0, checking: 0, ai: 0, absent: 0 });
    g.total++; g[state.status.get(p.id)]++;
  }
  return {
    round,
    groups,
    status: Object.fromEntries(world.people.map((p) => [p.id, state.status.get(p.id)])),
    aiReason: Object.fromEntries(state.aiReason),
    provers: Object.fromEntries([...state.provers].map(([id, ps]) => [id, ps])),
    S: Object.fromEntries(world.people.map((p) => [p.id, +state.S.get(p.id).toFixed(2)])),
    L: Object.fromEntries(world.people.map((p) => [p.id, +state.L.get(p.id).toFixed(2)])),
    blame: Object.fromEntries(world.people.map((p) => [p.id, +(state.blame.get(p.id) ?? 0).toFixed(2)])),
    // SybilRank from the roots (median member = 1.0), for the app-facing trust number on the stage
    root: Object.fromEntries(world.people.map((p) => [p.id, +(state.root.get(p.id) ?? 0).toFixed(3)])),
  };
}

/** A short report used by the CLI and the tests: what happened to each kind of player. */
export function outcome(world, run) {
  const tl = run.timeline, last = tl[tl.length - 1];
  const share = (snap, group) => {
    const g = snap.groups[group];
    return g ? (g.independent + g.proven) / g.total : 0;
  };
  const farmPeak = Math.max(...tl.map((s) => share(s, "farm")));
  const peakRound = tl.findIndex((s) => share(s, "farm") === farmPeak);
  const crumbled = farmPeak > 0 ? tl.findIndex((s, i) => i > peakRound && share(s, "farm") < 0.1) : -1;
  const kindStatus = (kind) => world.people.filter((p) => p.kind === kind).map((p) => last.status[p.id]);
  const accompliceCut = world.people.filter((p) => p.kind === "accomplice").map((p) => last.blame[p.id] >= run.params.blameLimit);
  const botsPastSybilRank = world.people.filter((p) => p.kind === "bot" && run.final.root.get(p.id) >= run.final.cutoff).length;
  const realPeople = world.people.filter((p) => ["human", "victim"].includes(p.kind));
  const hurt = realPeople.filter((p) => !["independent", "proven"].includes(last.status[p.id]) && p.group !== "hamlet");
  const hamletDone = tl.findIndex((s) => share(s, "hamlet") >= 0.9);
  const undecided = world.people.filter((p) => ["checking", "absent"].includes(last.status[p.id])).length;
  return {
    hamletProven: share(last, "hamlet"),
    hamletRound: hamletDone,
    farmPeak, farmFinal: share(last, "farm"), farmCrumbledRound: crumbled,
    farmAi: last.groups.farm ? last.groups.farm.ai / last.groups.farm.total : 0,
    undecided,
    accomplice: kindStatus("accomplice"), accompliceCut, botsPastSybilRank,
    griefer: kindStatus("griefer"), aiForHuman: kindStatus("aiForHuman"),
    victims: kindStatus("victim"),
    realHurt: hurt.map((p) => `${p.id}:${last.status[p.id]}`),
  };
}
