// Shapes shared with Irina's code. Question, Match, QuestionResult and ScoreResult
// follow backend-contract.md; Question adds `answerType` (an extra field, so code
// written against the contract keeps working).

import type { AnswerType, ChallengeKind, Level, RelationType } from "./constants";

export type { AnswerType, ChallengeKind, Level, RelationType };

export type Question = {
  id: string;
  text: string;
  level: Level;
  answerType: AnswerType;
};

/** 5 questions x 3 answers. Empty strings are allowed for unanswered slots. */
export type Answers = string[][];

export type Match = {
  a: string;
  b: string;
  rarity: "common" | "rare";
  weight: number;
};

export type Verdict = "fail" | "human" | "suspicious";

export type QuestionResult = {
  questionId: string;
  matches: Match[];
  overlap: number;
  verdict: Verdict;
};

export type Outcome = "passed" | "failed" | "suspicious";

export type ScoreResult = {
  results: QuestionResult[];
  score: number;
  outcome: Outcome;
  reasons: string[];
  /** Set when the AI couldn't judge: the outcome is "failed", but the pair should be allowed to retry. */
  error?: "scoring_unavailable";
};

export type GenerateInput = {
  relation: RelationType;
  community: string;
  kind: ChallengeKind;
  /** Names used to fill [NEWCOMER] and [MEMBER] in the question text. */
  names?: { newcomer: string; member: string };
};

export type GenerateResult = {
  questions: Question[];
  /** The AI's own 3 guesses per question; empty strings when unavailable. */
  aiGuesses: string[][];
  source: "llm" | "bank";
};

export type ScoreInput = {
  questions: Question[];
  aiGuesses: string[][];
  relation: RelationType;
  answersA: Answers;
  answersB: Answers;
};
