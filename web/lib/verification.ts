// The bridge to Raisa's verification module (/verification). Server-only.
// Her code stays in /verification with its own tests; the web app only calls it through here,
// so the rest of /web never imports from ../verification directly.
//
// Which AI is used is decided by Raisa's getDefaultLLM() from env (web/.env.local):
//   VERIFICATION_LLM=claude + ANTHROPIC_API_KEY   or   VERIFICATION_LLM=gemini + GEMINI_API_KEY
// Without them, questions come from the hand-written bank and scoring runs without an AI.
import "server-only";
import {
  generateQuestions as generateWithVerification,
  scoreChallenge as scoreWithVerification,
} from "../../verification/src";
import type { GenerateResult, Question, ScoreResult } from "./types";
import type { RelationType, RequestKind } from "./types";

/** 5 questions + the AI's 3 guesses for each. [NEWCOMER]/[MEMBER] are filled with the names. */
export async function generateQuestions(input: {
  relation: RelationType;
  community: string;
  kind: RequestKind;
  names: { newcomer: string; member: string };
}): Promise<GenerateResult> {
  return generateWithVerification(input, {
    onFallback: (reason) => console.warn(`[verification] AI unavailable, using the question bank: ${reason}`),
  });
}

/** Scores both people's answers ([5][3] each). Never throws for an AI failure: see result.error. */
export async function scoreChallenge(input: {
  questions: Question[];
  aiGuesses: string[][];
  relation: RelationType;
  answersA: string[][];
  answersB: string[][];
}): Promise<ScoreResult> {
  return scoreWithVerification(input, {
    onError: (reason) => console.warn(`[verification] scoring problem: ${reason}`),
  });
}
