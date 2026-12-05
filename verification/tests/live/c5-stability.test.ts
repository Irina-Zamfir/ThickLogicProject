// PLAN.md step C5: every fixture, 3 times. The outcome must be the same every run.
//   npm run test:live -- tests/live/c5-stability.test.ts      (12 calls: copy-paste never reaches the AI)
import { afterAll, expect, test } from "vitest";
import { createClaudeLLM } from "../../src/claude";
import { scoreChallenge } from "../../src/scoreChallenge";
import type { ScoreResult } from "../../src/types";
import { loadFixtures, saveLive } from "./helpers";

const RUNS = 3;
const llm = createClaudeLLM();
const record: Record<string, { expected: string; runs: { outcome: string; score: number; verdicts: string[]; error?: string; seconds: number; matches: string[][] }[] }> = {};

afterAll(() => saveLive("c5", { step: "C5", model: llm.model, runsPerFixture: RUNS, fixtures: record }));

test.each(loadFixtures())("C5: %s, 3 runs", async (name, f) => {
  record[name] = { expected: f.expected.outcome, runs: [] };
  for (let run = 1; run <= RUNS; run++) {
    const started = Date.now();
    const r: ScoreResult = await scoreChallenge(f, { llm, timeoutMs: 90_000 });
    const seconds = (Date.now() - started) / 1000;
    record[name].runs.push({
      outcome: r.outcome, score: r.score, verdicts: r.results.map((x) => x.verdict), error: r.error, seconds,
      matches: r.results.map((q) => q.matches.map((m) => `${m.a} = ${m.b} [${m.rarity}]`)),
    });
    console.log(`${name} run ${run}: ${r.outcome} | score ${r.score} | ${r.results.map((x) => x.verdict).join(",")} | ${seconds.toFixed(1)}s${r.error ? ` | ${r.error}` : ""}`);
  }
  const outcomes = record[name].runs.map((x) => x.outcome);
  expect(outcomes).toEqual(Array(RUNS).fill(f.expected.outcome));
}, 300_000);
