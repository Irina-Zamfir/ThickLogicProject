// PLAN.md step C3: Claude writes ONE set of 5 questions (+ its guesses) for a grandparent challenge.
//   npm run test:live -- tests/live/c3-generate.test.ts      (1 call, 2 if the first reply is malformed)
import { expect, test } from "vitest";
import { createClaudeLLM } from "../../src/claude";
import { generateQuestions } from "../../src/generateQuestions";
import { saveLive } from "./helpers";

test("C3: Claude writes a grandparent challenge", async () => {
  const llm = createClaudeLLM();
  const fallbacks: string[] = [];
  const started = Date.now();
  const r = await generateQuestions(
    { relation: "grandparent", community: "romanian", kind: "join", names: { newcomer: "Ana", member: "Maria" } },
    { llm, timeoutMs: 90_000, onFallback: (m) => fallbacks.push(m) },
  );
  const seconds = (Date.now() - started) / 1000;

  saveLive("c3", { step: "C3", model: llm.model, seconds, source: r.source, fallbacks, questions: r.questions, aiGuesses: r.aiGuesses });
  console.log(`model: ${llm.model} | ${seconds.toFixed(1)}s | source: ${r.source}`);
  r.questions.forEach((q, i) => console.log(`  [${q.level}/${q.answerType}] ${q.text}\n      AI guesses: ${r.aiGuesses[i]!.join(" | ")}`));
  if (fallbacks.length) console.log(`fallback reason: ${fallbacks.join("; ")}`);

  expect(r.source).toBe("llm");
});
