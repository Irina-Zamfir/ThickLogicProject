import { fillPlaceholders, pickFromBank, questionPool, type BankQuestion } from "./bank";
import { ANSWER_SLOTS, LEVELS } from "./constants";
import { getDefaultLLM } from "./defaultLLM";
import { askJSON, LLMError, type LLM } from "./llm";
import { buildGeneratePrompt, buildGuessPrompt } from "./prompts";
import { generateReplySchema, guessReplySchema } from "./schemas";
import type { GenerateInput, GenerateResult, Question } from "./types";

export type GenerateDeps = {
  /** The AI to use. Omit for the default (none unless VERIFICATION_LLM=gemini); null forces the bank. */
  llm?: LLM | null;
  random?: () => number;
  /** Saved AI guesses for bank questions, by question id (PLAN.md step C6). */
  guessCache?: Record<string, string[]>;
  /** Called when the AI fails and the bank is used instead. */
  onFallback?: (reason: string) => void;
  /** Max wait for each AI reply (default DEFAULT_TIMEOUT_MS). */
  timeoutMs?: number;
};

const EXAMPLE_COUNT = 10;
const EMPTY_GUESSES = (): string[] => Array.from({ length: ANSWER_SLOTS }, () => "");

function sampleExamples(pool: BankQuestion[], random: () => number): BankQuestion[] {
  return [...pool].map((q) => ({ q, k: random() })).sort((x, y) => x.k - y.k).slice(0, EXAMPLE_COUNT).map((x) => x.q);
}

function withNames(questions: Question[], names: GenerateInput["names"]): Question[] {
  return names ? questions.map((q) => ({ ...q, text: fillPlaceholders(q.text, names) })) : questions;
}

/**
 * 5 questions for a challenge plus the AI's own 3 guesses for each (the yardstick for
 * "common" answers). Uses the AI when there is one and falls back to the bank otherwise.
 * Without `names`, question texts keep [NEWCOMER]/[MEMBER]: fill them with fillPlaceholders.
 */
export async function generateQuestions(input: GenerateInput, deps: GenerateDeps = {}): Promise<GenerateResult> {
  const { relation, community, kind, names } = input;
  const llm = "llm" in deps ? deps.llm : getDefaultLLM();
  const random = deps.random ?? Math.random;
  let failure: LLMError | null = null;

  if (llm) {
    try {
      const examples = sampleExamples(questionPool(relation, community), random);
      const reply = await askJSON(llm, { ...buildGeneratePrompt({ relation, community, kind, examples }), timeoutMs: deps.timeoutMs }, generateReplySchema(kind));
      const ordered = reply.questions
        .map((q, i) => ({ q, guesses: reply.aiGuesses[i]! }))
        .sort((x, y) => LEVELS.indexOf(x.q.level) - LEVELS.indexOf(y.q.level));
      return {
        questions: withNames(ordered.map(({ q }, i) => ({ id: `gen-${i + 1}`, ...q })), names),
        aiGuesses: ordered.map(({ guesses }) => guesses),
        source: "llm",
      };
    } catch (err) {
      failure = err instanceof LLMError ? err : new LLMError(String(err), "call_failed");
      deps.onFallback?.(failure.message);
    }
  }

  // Fallback: the hand-written bank.
  const questions = pickFromBank({ relation, kind, community, random });
  const guesses: (string[] | null)[] = questions.map((q) => deps.guessCache?.[q.id] ?? null);
  const missing = questions.filter((_, i) => guesses[i] === null);

  // Only ask for guesses if the AI is reachable (it replied, just badly); after a timeout, don't wait again.
  if (llm && missing.length > 0 && failure?.kind !== "timeout" && failure?.kind !== "call_failed") {
    try {
      const reply = await askJSON(llm, { ...buildGuessPrompt({ relation, community, questions: missing }), timeoutMs: deps.timeoutMs }, guessReplySchema(missing.length));
      let k = 0;
      guesses.forEach((g, i) => { if (g === null) guesses[i] = reply.aiGuesses[k++]!; });
    } catch {
      // No guesses: every match will count as rare. Acceptable (PLAN.md B3).
    }
  }

  return {
    questions: withNames(questions, names),
    aiGuesses: guesses.map((g) => g ?? EMPTY_GUESSES()),
    source: "bank",
  };
}
