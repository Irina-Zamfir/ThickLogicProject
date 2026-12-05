// The scoring arithmetic. No AI here: it takes the pairs the AI judge found and
// turns them into weights, verdicts, an outcome and plain-language reasons.

import { QUESTIONS_PER_CHALLENGE, SCORING } from "./constants";
import { normalize } from "./normalize";
import type { Match, Outcome, Question, QuestionResult, ScoreResult } from "./types";

/** One pair as the AI judge reports it. */
export type JudgedPair = { a: string; b: string; matchesAiGuess: boolean };

/**
 * Keep only pairs that really point at answers the two people gave, each answer used
 * at most once. Rarity: "common" if the judge says the AI guessed it OR either answer
 * is literally one of the AI's guesses (a safety net if the judge forgets).
 */
export function sanitizePairs(
  pairs: readonly JudgedPair[],
  answersA: readonly string[],
  answersB: readonly string[],
  aiGuesses: readonly string[],
): Match[] {
  const keysA = answersA.map(normalize);
  const keysB = answersB.map(normalize);
  const guessKeys = new Set(aiGuesses.map(normalize).filter(Boolean));
  const usedA = new Set<number>();
  const usedB = new Set<number>();
  const matches: Match[] = [];
  for (const pair of pairs) {
    const ia = keysA.indexOf(normalize(pair.a));
    const ib = keysB.indexOf(normalize(pair.b));
    if (ia < 0 || ib < 0 || usedA.has(ia) || usedB.has(ib)) continue;
    usedA.add(ia);
    usedB.add(ib);
    const common = pair.matchesAiGuess || guessKeys.has(keysA[ia]!) || guessKeys.has(keysB[ib]!);
    matches.push({
      a: answersA[ia]!,
      b: answersB[ib]!,
      rarity: common ? "common" : "rare",
      weight: common ? SCORING.COMMON_WEIGHT : SCORING.RARE_WEIGHT,
    });
  }
  return matches;
}

export type QuestionJudgement = {
  question: Question;
  matches: Match[];
  /** From the copy check: identical answers, same order. */
  copied: boolean;
};

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

export function scoreJudgements(judgements: readonly QuestionJudgement[]): ScoreResult {
  const results: QuestionResult[] = judgements.map(({ question, matches, copied }) => ({
    questionId: question.id,
    matches,
    overlap: matches.length,
    verdict: copied ? "suspicious" : matches.length === 0 ? "fail" : "human",
  }));

  // Copied questions don't count towards the score.
  const counted = results.filter((r) => r.verdict === "human");
  const score = counted.reduce((sum, r) => sum + r.matches.reduce((s, m) => s + m.weight, 0), 0);
  const rareCount = counted.reduce((n, r) => n + r.matches.filter((m) => m.rarity === "rare").length, 0);
  const commonCount = counted.reduce((n, r) => n + r.matches.filter((m) => m.rarity === "common").length, 0);
  const humanCount = counted.length;
  const copiedCount = results.filter((r) => r.verdict === "suspicious").length;
  const total = results.length || QUESTIONS_PER_CHALLENGE;

  const reasons: string[] = [];
  let outcome: Outcome;

  if (copiedCount >= SCORING.SUSPICIOUS_QUESTION_LIMIT) {
    outcome = "suspicious";
    reasons.push(
      `Answers were identical, word for word and in the same order, on ${plural(copiedCount, "question")}. ` +
      "Real people remember differently, so this looks copied or coordinated.",
    );
  } else {
    const enoughQuestions = humanCount >= SCORING.MIN_HUMAN_QUESTIONS;
    const enoughRare = rareCount >= SCORING.MIN_RARE_MATCHES;
    const enoughScore = score >= SCORING.MIN_SCORE;
    outcome = enoughQuestions && enoughRare && enoughScore ? "passed" : "failed";

    if (outcome === "passed") {
      reasons.push(
        `You shared answers on ${humanCount} of ${total} questions, including ` +
        `${plural(rareCount, "memory", "memories")} an AI couldn't guess.`,
      );
    } else {
      if (!enoughQuestions) {
        reasons.push(
          `Only ${humanCount} of ${total} questions had an answer in common ` +
          `(at least ${SCORING.MIN_HUMAN_QUESTIONS} needed).`,
        );
      }
      if (!enoughRare) {
        reasons.push(
          commonCount > 0
            ? "Only common answers matched, the kind anyone from the culture (or an AI) would give. No shared memories were found."
            : "No shared memories were found.",
        );
      }
      if (!enoughScore && enoughQuestions && enoughRare) {
        reasons.push(`The match score was ${score}, below the ${SCORING.MIN_SCORE} needed.`);
      }
    }
    if (copiedCount > 0) {
      reasons.push(`${plural(copiedCount, "question")} had identical answers and did not count.`);
    }
  }

  return { results, score, outcome, reasons };
}
