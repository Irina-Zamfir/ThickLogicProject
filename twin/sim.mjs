// Runs every scenario on many random worlds and prints what happened to each kind of player.
//   node twin/sim.mjs            (20 worlds)
//   node twin/sim.mjs 50
//   node twin/sim.mjs 50 k=20 gamma=0.6     (override any number in core/score.mjs or core/sim.mjs)
import { buildWorld } from "./core/world.mjs";
import { outcome, simulate } from "./core/sim.mjs";
import { DEFAULTS, threshold, weights } from "./core/score.mjs";

export const SCENARIOS = [
  { name: "everything", note: "accomplice, 2 victims, reports on", world: {}, sim: {} },
  { name: "two-phone farm", note: "no accomplice: the farm only proves itself", world: { accomplice: false }, sim: {} },
  { name: "no reports", note: "accomplice; only the 2 victims bring real people in", world: {}, sim: { reports: false } },
  { name: "hidden farm", note: "accomplice, no victims, no reports: the farm never touches a real person", world: { victims: 0 }, sim: { reports: false } },
  { name: "busy farm, no reports", note: "accomplice; the farm links to 8 real people, nobody reports it", world: { victims: 8 }, sim: { reports: false } },
  { name: "forgetful people", note: "real people match on only 50% of questions (instead of 60%)", world: {}, sim: { a: 0.5 } },
];

const pct = (x) => `${Math.round(x * 100)}%`;
const avg = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : NaN);

export function runScenario(sc, seeds, overrides = {}) {
  const rows = [];
  for (let seed = 1; seed <= seeds; seed++) {
    const world = buildWorld({ ...sc.world, seed });
    rows.push(outcome(world, simulate(world, { ...overrides, ...sc.sim })));
  }
  const count = (f) => rows.filter(f).length;
  return {
    rows,
    summary: {
      hamletProven: avg(rows.map((r) => r.hamletProven)),
      hamletRound: avg(rows.filter((r) => r.hamletRound >= 0).map((r) => r.hamletRound)),
      farmPeak: avg(rows.map((r) => r.farmPeak)),
      farmFinal: avg(rows.map((r) => r.farmFinal)),
      crumbled: count((r) => r.farmCrumbledRound >= 0),
      crumbleRound: avg(rows.filter((r) => r.farmCrumbledRound >= 0).map((r) => r.farmCrumbledRound)),
      accompliceCut: count((r) => r.accompliceCut.length && r.accompliceCut.every(Boolean)),
      botsPastSybilRank: avg(rows.map((r) => r.botsPastSybilRank)),
      grieferCaught: count((r) => r.griefer.every((s) => s !== "independent")),
      aiCaught: count((r) => r.aiForHuman.every((s) => s === "ai")),
      victimsOk: count((r) => r.victims.every((s) => s === "independent" || s === "proven")),
      realHurt: avg(rows.map((r) => r.realHurt.length)),
      farmAi: avg(rows.map((r) => r.farmAi)),
      undecided: avg(rows.map((r) => r.undecided)),
    },
  };
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, "/")}` || process.argv[1]?.endsWith("sim.mjs")) {
  const seeds = Number(process.argv[2] || 20);
  const overrides = Object.fromEntries(process.argv.slice(3).map((a) => a.split("=")).map(([k, v]) => [k, v === "true" ? true : v === "false" ? false : Number(v)]));
  const P = { ...DEFAULTS, ...overrides }, w = weights(P);
  console.log(`α = ${w.alpha.toFixed(2)}  δ = ${w.delta.toFixed(2)}  β = ${w.beta.toFixed(2)}  μ = ${w.mu.toFixed(2)}  τ = ${threshold(P).toFixed(2)}  k = ${P.k}  γ = ${P.gamma}  D = ${P.D}  (${seeds} worlds each)\n`);
  for (const sc of SCENARIOS) {
    const { summary: s } = runScenario(sc, seeds, overrides);
    console.log(`${sc.name}: ${sc.note}`);
    console.log(`  hamlet proven ${pct(s.hamletProven)} (90% by round ${s.hamletRound.toFixed(1)})`);
    console.log(`  farm proven at peak ${pct(s.farmPeak)}, at the end ${pct(s.farmFinal)}; crumbled in ${s.crumbled}/${seeds}` + (s.crumbled ? ` (round ${s.crumbleRound.toFixed(1)})` : ""));
    if (sc.world.accomplice !== false) console.log(`  accomplice can no longer lend proof in ${s.accompliceCut}/${seeds}`);
    console.log(`  farm accounts past SybilRank on roots alone: ${s.botsPastSybilRank.toFixed(2)} per world`);
    console.log(`  griefer lost standing ${s.grieferCaught}/${seeds}, AI-for-human called AI ${s.aiCaught}/${seeds}, victims unharmed ${s.victimsOk}/${seeds}`);
    console.log(`  farm called AI at the end: ${pct(s.farmAi)}; still undecided at the end: ${s.undecided.toFixed(2)} people per world`);
    console.log(`  real people (outside the hamlet) not proven at the end: ${s.realHurt.toFixed(2)} per world\n`);
  }
}
