// One live twin check: two people answer the same 5 questions, each twin guesses its own person's
// answers from phone data, and a judge decides which answers match. 5 AI calls: 2 players, 2 twins, 1 judge.
import { mkdirSync, writeFileSync } from "node:fs";
import { chatJSON } from "./llm.mjs";
import { publicConfig } from "./config.mjs";
import { CAST, QUESTIONS, cleanAnswers, mockPlayer, mockTwin, pickQuestions, playerPrompt, relationFor, twinPrompt } from "./prompts.mjs";
import { judge } from "./judge.mjs";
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
  // per question, three blind comparisons: A with B, A with A's twin, B with B's twin
  const comps = qs.flatMap((q, i) => [
    // who wrote each side, so "my X" and "his X" line up (a twin writes as its person)
    { question: q.text, a: seen.answersA[i], b: seen.answersB[i], who: [names.a, names.b] },
    { question: q.text, a: seen.answersA[i], b: seen.twinA[i], who: [names.a, names.a] },
    { question: q.text, a: seen.answersB[i], b: seen.twinB[i], who: [names.b, names.b] },
  ]);
  const judged = await judge(comps, { env });
  const v = judged.verdicts;
  // Matching the partner: only a specific match counts (a generic answer is just as easy to guess for an AI).
  // The twin test: any match counts, generic too (an AI is just as predictable when it's generic). Measured:
  // each rule separates people from AI better for its own half (node twin/check.mjs measure).
  const rows = qs.map((_, i) => {
    const [m, pa1, pb1] = v.slice(i * 3, i * 3 + 3);
    return { m: m.counts, p1: pa1.kind != null, p2: pb1.kind != null, why: { m: m.pair, pA: pa1.pair, pB: pb1.pair }, kind: { m: m.kind, pA: pa1.kind, pB: pb1.kind } };
  });
  const wts = weights(DEFAULTS);
  const result = {
    at: new Date().toISOString(),
    scenario: sc, seed, config: publicConfig(env),
    ...seen, rows,
    // points as if each partner were proven (w = 1): the partner half and the twin half
    pointsA: checkPoints(rows.map((r) => ({ m: r.m, p: r.p1 })), 1, wts),
    pointsB: checkPoints(rows.map((r) => ({ m: r.m, p: r.p2 })), 1, wts),
    judges: { models: judged.models, disputes: judged.disputes, warning: judged.warning },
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
  const add = (x, v) => { x.n++; if (v) x.yes++; };
  // every rate counted both ways: only specific matches ("s"), or any match, generic too ("g")
  const both = () => ({ s: tally(), g: tally() });
  const T = { a: both(), b: both(), c: both(), d: both(), farmM: both(), farmP: both() };
  const put = (x, kind) => { add(x.s, kind === "specific"); add(x.g, kind != null); };
  const checks = [], errors = [];
  for (let round = 0; round < times; round++) {
    for (const sc of SCENARIOS) {
      try {
        const r = await runCheck(sc.id, { seed: 1000 + round * 37 + sc.id.length, env, save });
        checks.push(r); onCheck?.(r);
        for (const { kind: k } of r.rows) {
          if (sc.real) { put(T.a, k.m); put(T.b, k.pA); put(T.b, k.pB); }
          else if (sc.id === "farm") { put(T.farmM, k.m); put(T.farmP, k.pA); put(T.farmP, k.pB); }
          else {
            put(T.c, k.m);
            if (sc.kindA === "agent") put(T.d, k.pA);
            if (sc.kindB === "human") put(T.b, k.pB);
          }
        }
      } catch (e) {
        errors.push(`${sc.id}: ${e.message}`); onCheck?.(null, e, sc);
        // out of quota for a while (a daily limit, not a per-minute one): stop instead of failing every check
        if (e.status === 429 && Number(e.retryAfter) > 65) { errors.push("stopped: the provider's limit won't reset soon"); return finish(); }
      }
    }
  }
  return finish();

  function finish() {
    const rate = (x) => (x.n ? x.yes / x.n : null);
    const clamp = (v) => (v == null ? null : Math.min(0.95, Math.max(0.05, +v.toFixed(2))));
    const view = (x) => ({ ...x, rate: rate(x) });
    // the rules in use: matching counts only specific matches, the twin test counts any match
    const t = { a: T.a.s, c: T.c.s, b: T.b.g, d: T.d.g, farmM: T.farmM.s, farmP: T.farmP.g };
    const est = { a: clamp(rate(t.a)), b: clamp(rate(t.b)), c: clamp(rate(t.c)), d: clamp(rate(t.d)) };
    // how much one question tells apart people from AI: the log-ratio of the two rates (bigger is better)
    const sep = (x, y) => (rate(x) != null && rate(y) != null ? Math.log(clamp(rate(x)) / clamp(rate(y))) : null);
    return {
      raw: Object.fromEntries(Object.entries(t).map(([k, x]) => [k, view(x)])),
      // the other rule, for comparison
      other: { a: view(T.a.g), c: view(T.c.g), b: view(T.b.s), d: view(T.d.s) },
      separation: {
        match: { specific: sep(T.a.s, T.c.s), any: sep(T.a.g, T.c.g) },
        twin: { specific: sep(T.d.s, T.b.s), any: sep(T.d.g, T.b.g) },
      },
      estimates: est,
      farm: { match: rate(t.farmM), twin: rate(t.farmP) },
      simCommand: Object.values(est).every((v) => v != null) ? `node twin/sim.mjs 50 a=${est.a} b=${est.b} c=${est.c} d=${est.d}` : null,
      checks: checks.length, errors,
    };
  }
}

export const QUESTION_COUNT = QUESTIONS;
