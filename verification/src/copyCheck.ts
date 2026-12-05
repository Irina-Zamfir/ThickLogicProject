import { ANSWER_SLOTS, SCORING } from "./constants";
import { normalize } from "./normalize";

/**
 * Real people remember differently. If both gave all 3 answers identical and in the
 * same order, that question looks copied: coordination, or the same AI on both sides.
 * Takes cleaned answers (see cleanAnswers).
 */
export function isCopied(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== ANSWER_SLOTS || b.length !== ANSWER_SLOTS) return false;
  return a.every((answer, i) => normalize(answer) === normalize(b[i] ?? ""));
}

export type CopyCheck = {
  /** One flag per question. */
  copied: boolean[];
  copiedCount: number;
  /** Enough copied questions to call the whole challenge suspicious. */
  suspicious: boolean;
};

export function copyCheck(answersA: string[][], answersB: string[][]): CopyCheck {
  const copied = answersA.map((a, i) => isCopied(a, answersB[i] ?? []));
  const copiedCount = copied.filter(Boolean).length;
  return { copied, copiedCount, suspicious: copiedCount >= SCORING.SUSPICIOUS_QUESTION_LIMIT };
}
