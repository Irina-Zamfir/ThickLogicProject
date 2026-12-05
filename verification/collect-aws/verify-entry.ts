// What the collection server needs from the verification module, bundled into
// collect-aws/lambda/verification.mjs by collect-aws/build.py (rolldown), so plain Node and Lambda can run it.
import { createClaudeLLM, readClaudeKey } from "../src/claude";
import { askJSON, type LLM } from "../src/llm";
import { buildGuessPrompt } from "../src/prompts";
import { guessReplySchema } from "../src/schemas";
import { scoreChallenge } from "../src/scoreChallenge";
import type { Question, RelationType, ScoreResult } from "../src/types";

export { createClaudeLLM, readClaudeKey };

export type PairScore = { aiGuesses: string[][]; result: ScoreResult; errors: string[]; seconds: number };

/** Ask the AI for its own guesses (the yardstick for "common"), then judge the pair. 2 AI calls. */
export async function scorePair(
  input: { questions: Question[]; relation: RelationType; answersA: string[][]; answersB: string[][]; community?: string },
  llm: LLM,
  timeoutMs = 90_000,
): Promise<PairScore> {
  const started = Date.now();
  const errors: string[] = [];
  const { questions, relation } = input;
  let aiGuesses: string[][];
  try {
    const reply = await askJSON(llm, { ...buildGuessPrompt({ relation, community: input.community ?? "romanian", questions }), timeoutMs }, guessReplySchema(questions.length));
    aiGuesses = reply.aiGuesses;
  } catch (e) {
    // No guesses: every match counts as rare (PLAN.md B3). Still judge the pair.
    errors.push(`guesses: ${(e as Error).message}`);
    aiGuesses = questions.map(() => ["", "", ""]);
  }
  const result = await scoreChallenge(
    { questions, aiGuesses, relation, answersA: input.answersA, answersB: input.answersB },
    { llm, timeoutMs, onError: (m) => errors.push(`judge: ${m}`) },
  );
  return { aiGuesses, result, errors, seconds: (Date.now() - started) / 1000 };
}
