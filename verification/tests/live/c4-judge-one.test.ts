// PLAN.md step C4: Claude judges ONE fixture (the real grandmother-grandchild pair).
//   npm run test:live -- tests/live/c4-judge-one.test.ts      (1 call)
import { expect, test } from "vitest";
import { createClaudeLLM } from "../../src/claude";
import { scoreChallenge } from "../../src/scoreChallenge";
import { loadFixtures, saveLive } from "./helpers";

test("C4: Claude judges the human pair", async () => {
  const [, f] = loadFixtures().find(([n]) => n === "human-pair")!;
  const llm = createClaudeLLM();
  const errors: string[] = [];
  const started = Date.now();
  const r = await scoreChallenge(f, { llm, timeoutMs: 90_000, onError: (m) => errors.push(m) });
  const seconds = (Date.now() - started) / 1000;

  saveLive("c4", { step: "C4", model: llm.model, seconds, errors, expected: f.expected, result: r });
  console.log(`model: ${llm.model} | ${seconds.toFixed(1)}s | outcome ${r.outcome} (expected ${f.expected.outcome}) | score ${r.score} (hand-written ${f.expected.score})`);
  r.results.forEach((q, i) => {
    console.log(`  Q${i + 1} ${q.verdict}: ${q.matches.map((m) => `"${m.a}" = "${m.b}" [${m.rarity}]`).join(", ") || "(no match)"}`);
  });
  console.log(`  reasons: ${r.reasons.join(" ")}`);
  if (errors.length) console.log(`errors: ${errors.join("; ")}`);

  expect(r.error).toBeUndefined();
  expect(r.outcome).toBe(f.expected.outcome);
});
