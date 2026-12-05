import { ANSWER_SLOTS, MAX_ANSWER_LENGTH } from "./constants";
import type { Answers } from "./types";

/**
 * Comparison form of an answer: lowercase, no diacritics (ă â î ș ț, also the old ş ţ),
 * no punctuation, single spaces. "  Sărmăluțe! " -> "sarmalute".
 */
export function normalize(answer: string): string {
  return answer
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Display form of one person's answers to one question: trimmed, capped in length,
 * empty slots and repeats (same normalized text) dropped. At most ANSWER_SLOTS.
 */
export function cleanQuestionAnswers(answers: readonly string[] | undefined): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of (answers ?? []).slice(0, ANSWER_SLOTS)) {
    const display = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, MAX_ANSWER_LENGTH);
    const key = normalize(display);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(display);
  }
  return out;
}

/** cleanQuestionAnswers for every question; missing questions become []. */
export function cleanAnswers(answers: Answers | undefined, questionCount: number): string[][] {
  return Array.from({ length: questionCount }, (_, i) => cleanQuestionAnswers(answers?.[i]));
}
