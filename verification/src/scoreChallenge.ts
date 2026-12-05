import { copyCheck } from "./copyCheck";
import { getDefaultLLM } from "./defaultLLM";
import { askJSON, type LLM } from "./llm";
import { cleanAnswers } from "./normalize";
import { buildJudgePrompt, type JudgeItem } from "./prompts";
import { judgeReplySchema } from "./schemas";
import { sanitizePairs, scoreJudgements, type QuestionJudgement } from "./score";
import type { ScoreInput, ScoreResult } from "./types";

export type ScoreDeps = {
  /** The AI judge. Omit for the default (none unless VERIFICATION_LLM=gemini). */
  llm?: LLM | null;
  onError?: (reason: string) => void;
  /** Max wait for the judge's reply (default DEFAULT_TIMEOUT_MS). */
  timeoutMs?: number;
};

/** When the AI can't judge, nobody gets in: the result is "failed", marked so Irina's code can offer a retry. */
function scoringUnavailable(input: ScoreInput): ScoreResult {
  return {
    results: input.questions.map((q) => ({ questionId: q.id, matches: [], overlap: 0, verdict: "fail" })),
    score: 0,
    outcome: "failed",
    reasons: ["We couldn't score the answers right now. Please try again."],
    error: "scoring_unavailable",
  };
}

/**
 * Decide whether two people share a life. Steps: clean the answers, run the copy check
 * (no AI needed if it's already suspicious), ask the AI judge to pair answers by meaning,
 * then do the arithmetic.
 */
export async function scoreChallenge(input: ScoreInput, deps: ScoreDeps = {}): Promise<ScoreResult> {
  const n = input.questions.length;
  const answersA = cleanAnswers(input.answersA, n);
  const answersB = cleanAnswers(input.answersB, n);
  const copies = copyCheck(answersA, answersB);

  const judgements: QuestionJudgement[] = input.questions.map((question, i) => ({
    question, matches: [], copied: copies.copied[i]!,
  }));
  if (copies.suspicious) return scoreJudgements(judgements);

  // Only questions where both answered and nothing was copied need the judge.
  const toJudge = judgements
    .map((j, i) => ({ j, i }))
    .filter(({ j, i }) => !j.copied && answersA[i]!.length > 0 && answersB[i]!.length > 0);
  if (toJudge.length === 0) return scoreJudgements(judgements);

  const llm = "llm" in deps ? deps.llm : getDefaultLLM();
  if (!llm) {
    deps.onError?.("no AI configured");
    return scoringUnavailable(input);
  }

  const items: JudgeItem[] = toJudge.map(({ j, i }) => ({
    question: j.question,
    answersA: answersA[i]!,
    answersB: answersB[i]!,
    aiGuesses: (input.aiGuesses[i] ?? []).filter(Boolean),
  }));

  let reply;
  try {
    reply = await askJSON(llm, { ...buildJudgePrompt({ relation: input.relation, items }), timeoutMs: deps.timeoutMs }, judgeReplySchema);
  } catch (err) {
    deps.onError?.((err as Error).message);
    return scoringUnavailable(input);
  }

  const pairsById = new Map(reply.questions.map((q) => [q.questionId, q.pairs]));
  for (const { j, i } of toJudge) {
    j.matches = sanitizePairs(pairsById.get(j.question.id) ?? [], answersA[i]!, answersB[i]!, input.aiGuesses[i] ?? []);
  }
  return scoreJudgements(judgements);
}
