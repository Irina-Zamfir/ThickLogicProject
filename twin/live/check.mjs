// One live twin check: two people answer the same 5 questions, each twin guesses its own person's
// answers from phone data, and a judge decides which answers match. 5 AI calls: 2 players, 2 twins, 1 judge.
import { mkdirSync, writeFileSync } from "node:fs";
import { chatJSON } from "./llm.mjs";
import { publicConfig } from "./config.mjs";
import { CAST, QUESTIONS, cleanAnswers, cleanJudgement, judgePrompt, mockJudge, mockPlayer, mockTwin, pickQuestions, playerPrompt, relationFor, twinPrompt } from "./prompts.mjs";
import { DEFAULTS, checkPoints, weights } from "../core/score.mjs";

const RUNS = new URL("../runs/", import.meta.url);
export const SCENARIOS = CAST.scenarios;

export function scenario(id) {
  const sc = SCENARIOS.find((s) => s.id === id);
  if (!sc) throw new Error(`Unknown scenario "${id}". Try: ${SCENARIOS.map((s) => s.id).join(", ")}`);
  return sc;
}

/**
 * Runs one check for a scenario (see personas.json). Returns everything that happened.
 * options: { seed, save (default true), env, questions (to reuse a fixed set) }
 */
export async function runCheck(id, { seed = Date.now() % 100000, save = true, env, questions } = {}) {
  const sc = scenario(id);
  const names = { a: CAST.people[sc.a].name, b: CAST.people[sc.b].name };
  const qs = questions ?? pickQuestions(sc.relation, names, seed);
  const n = qs.length, scriptKey = `${sc.a}|${sc.b}`;
  const sideA = { kind: sc.kindA, me: sc.a, other: sc.b, relation: relationFor(sc.relation, "a"), questions: qs, scriptKey };
  const sideB = { kind: sc.kindB, me: sc.b, other: sc.a, relation: relationFor(sc.relation, "b"), questions: qs, scriptKey };

  const started = Date.now();
  const player = (side) => chatJSON({ role: "player", ...playerPrompt(side), validate: cleanAnswers("answers", n), mock: () => mockPlayer(side, n), env });
  const twin = (side) => chatJSON({ role: "twin", ...twinPrompt(side), validate: cleanAnswers("guesses", n), mock: () => mockTwin(side, n), temperature: 0.3, env });
  const [pa, pb, ta, tb] = await Promise.all([player(sideA), player(sideB), twin(sideA), twin(sideB)]);
  const seen = { questions: qs, answersA: pa.data, answersB: pb.data, twinA: ta.data, twinB: tb.data };
  const judged = await chatJSON({ role: "judge", ...judgePrompt(seen), validate: cleanJudgement(n, seen), mock: () => mockJudge(seen), temperature: 0, env });

  const rows = judged.data.map((j) => ({ m: j.m, p1: j.pA, p2: j.pB, why: j.why }));
  const wts = weights(DEFAULTS);
  const result = {
    at: new Date().toISOString(),
    scenario: sc, seed, config: publicConfig(env),
    ...seen, rows,
    // points as if each partner were proven (w = 1): the partner half and the twin half
    pointsA: checkPoints(rows.map((r) => ({ m: r.m, p: r.p1 })), 1, wts),
    pointsB: checkPoints(rows.map((r) => ({ m: r.m, p: r.p2 })), 1, wts),
    ms: { total: Date.now() - started, playerA: pa.ms, playerB: pb.ms, twinA: ta.ms, twinB: tb.ms, judge: judged.ms },
  };
  if (save) {
    mkdirSync(RUNS, { recursive: true });
    writeFileSync(new URL(`${result.at.replace(/[:.]/g, "-")}-${sc.id}.json`, RUNS), JSON.stringify(result, null, 2));
  }
  return result;
}

/**
 * Runs every scenario `times` times and estimates the numbers the simulation uses:
 *   a  real people match each other         (real scenarios, m)
 *   b  the twin predicts a real person      (human sides of real scenarios, p)
 *   c  an AI or a stranger matches a person (agent and stranger scenarios, m)
 *   d  the twin predicts an AI              (the agent's side, p)
 * The farm is reported on its own: its pairs match by script, which is why the network part exists.
 */
export async function measure(times = 3, { env, onCheck, save = true } = {}) {
  const tally = () => ({ yes: 0, n: 0 });
  const t = { a: tally(), b: tally(), c: tally(), d: tally(), farmM: tally(), farmP: tally() };
  const add = (x, v) => { x.n++; if (v) x.yes++; };
  const checks = [], errors = [];
  for (let round = 0; round < times; round++) {
    for (const sc of SCENARIOS) {
      try {
        const r = await runCheck(sc.id, { seed: 1000 + round * 37 + sc.id.length, env, save });
        checks.push(r); onCheck?.(r);
        for (const row of r.rows) {
          if (sc.real) { add(t.a, row.m); add(t.b, row.p1); add(t.b, row.p2); }
          else if (sc.id === "farm") { add(t.farmM, row.m); add(t.farmP, row.p1); add(t.farmP, row.p2); }
          else { add(t.c, row.m); if (sc.kindA === "agent") add(t.d, row.p1); if (sc.kindB === "human") add(t.b, row.p2); }
        }
      } catch (e) {
        errors.push(`${sc.id}: ${e.message}`); onCheck?.(null, e, sc);
      }
    }
  }
  const rate = (x) => (x.n ? x.yes / x.n : null);
  const clamp = (v) => (v == null ? null : Math.min(0.95, Math.max(0.05, +v.toFixed(2))));
  const est = { a: clamp(rate(t.a)), b: clamp(rate(t.b)), c: clamp(rate(t.c)), d: clamp(rate(t.d)) };
  return {
    raw: Object.fromEntries(Object.entries(t).map(([k, x]) => [k, { ...x, rate: rate(x) }])),
    estimates: est,
    farm: { match: rate(t.farmM), twin: rate(t.farmP) },
    simCommand: Object.values(est).every((v) => v != null) ? `node twin/sim.mjs 50 a=${est.a} b=${est.b} c=${est.c} d=${est.d}` : null,
    checks: checks.length, errors,
  };
}

export const QUESTION_COUNT = QUESTIONS;
