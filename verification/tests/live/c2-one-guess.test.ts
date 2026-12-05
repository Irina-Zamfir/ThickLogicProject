// PLAN.md step C2: ONE real AI call. The AI's 3 guesses for ONE bank question.
// Uses Claude (key from ANTHROPIC_API_KEY or api_key). Run only on purpose:
//   npm run test:live -- tests/live/c2-one-guess.test.ts
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { loadBank } from "../../src/bank";
import { createClaudeLLM } from "../../src/claude";
import { askJSON } from "../../src/llm";
import { buildGuessPrompt } from "../../src/prompts";
import { guessReplySchema } from "../../src/schemas";

test("C2: Claude guesses the answers to one question", async () => {
  const question = loadBank().find((q) => q.id === "ro-grandparent-history-01")!;
  const llm = createClaudeLLM(); // throws "No Claude key" if the key isn't in the environment
  const prompt = buildGuessPrompt({ relation: "grandparent", community: "romanian", questions: [question] });

  const started = Date.now();
  const reply = await askJSON(llm, { ...prompt, timeoutMs: 60_000 }, guessReplySchema(1));

  console.log(`model: ${llm.model}`);
  console.log(`time: ${((Date.now() - started) / 1000).toFixed(1)}s`);
  console.log(`question: ${question.text}`);
  console.log(`AI guesses: ${JSON.stringify(reply.aiGuesses[0])}`);
  // Keep a record of every live result (no key in it): cache/live/c2.json
  const out = new URL("../../cache/live/", import.meta.url);
  mkdirSync(out, { recursive: true });
  writeFileSync(new URL("c2.json", out), JSON.stringify({
    step: "C2", at: new Date().toISOString(), model: llm.model, seconds: (Date.now() - started) / 1000,
    questionId: question.id, question: question.text, aiGuesses: reply.aiGuesses[0],
  }, null, 2) + "\n");

  expect(reply.aiGuesses).toHaveLength(1);
  expect(reply.aiGuesses[0]).toHaveLength(3);
});
