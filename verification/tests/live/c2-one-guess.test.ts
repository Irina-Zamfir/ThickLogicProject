// PLAN.md step C2: ONE real Gemini call. The AI's 3 guesses for ONE bank question.
// Run only on purpose:  npm run test:live -- tests/live/c2-one-guess.test.ts
import { expect, test } from "vitest";
import { loadBank } from "../../src/bank";
import { createGeminiLLM } from "../../src/gemini";
import { askJSON } from "../../src/llm";
import { buildGuessPrompt } from "../../src/prompts";
import { guessReplySchema } from "../../src/schemas";

test("C2: Gemini guesses the answers to one question", async () => {
  const question = loadBank().find((q) => q.id === "ro-grandparent-history-01")!;
  const llm = createGeminiLLM(); // throws "No Gemini key" if the key isn't in the environment
  const prompt = buildGuessPrompt({ relation: "grandparent", community: "romanian", questions: [question] });

  const reply = await askJSON(llm, { ...prompt, timeoutMs: 30_000 }, guessReplySchema(1));

  console.log(`model: ${llm.model}`);
  console.log(`question: ${question.text}`);
  console.log(`AI guesses: ${JSON.stringify(reply.aiGuesses[0])}`);
  expect(reply.aiGuesses).toHaveLength(1);
  expect(reply.aiGuesses[0]).toHaveLength(3);
});
