// Shared values for the verification module.
// RELATION_TYPES and the challenge sizes must match backend-contract.md.

export const RELATION_TYPES = [
  "mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle", "child",
  "partner", "friend", "roommate", "classmate", "teacher", "coworker", "neighbor",
] as const;
export type RelationType = (typeof RELATION_TYPES)[number];

export const LEVELS = ["culture", "history", "recent", "perspective"] as const;
export type Level = (typeof LEVELS)[number];

export const ANSWER_TYPES = ["trait", "person", "place", "thing", "event", "phrase", "topic"] as const;
export type AnswerType = (typeof ANSWER_TYPES)[number];

export const CHALLENGE_KINDS = ["join", "reverify"] as const;
export type ChallengeKind = (typeof CHALLENGE_KINDS)[number];

export const COMMUNITY_DEFAULT = "romanian";
export const QUESTIONS_PER_CHALLENGE = 5;
export const ANSWER_SLOTS = 3;
export const MAX_QUESTION_LENGTH = 120;
export const MAX_ANSWER_LENGTH = 80;

/** How many questions of each level a challenge gets. Each mix adds up to QUESTIONS_PER_CHALLENGE. */
export const LEVEL_MIX: Record<ChallengeKind, Record<Level, number>> = {
  join: { culture: 1, history: 2, recent: 1, perspective: 1 },
  // A fake that slipped in once has to fake fresh, private details again.
  reverify: { culture: 0, history: 1, recent: 2, perspective: 2 },
};

/** What counts as "the same answer" for each answer type. Sent to the AI judge. */
export const ANSWER_TYPE_RULES: Record<AnswerType, string> = {
  trait: "Similar meaning counts: 'stubborn' matches 'headstrong', 'always late' matches 'never on time'.",
  person: "Must be the same person: 'Andrei' matches 'Andrei from IT', but two different names never match.",
  place: "Must be the same specific place: 'the park by the lake' matches 'Herastrau'. 'a park' does not match a specific park.",
  thing: "Must be the same item: 'sarmale' matches 'cabbage rolls'. A category does not match an item ('food' does not match 'sarmale').",
  event: "Must be the same event, even if told differently: 'broke the window' matches 'the football incident'.",
  phrase: "Must be the same saying, even if worded a bit differently: 'don't sit in the draft' matches 'curent'.",
  topic: "Must be the same subject, even if described differently: 'her new job' matches 'Ana's work drama'.",
};

/** Scoring thresholds. Starting values: tuned later on the fixtures (PLAN.md step C5). */
export const SCORING = {
  COMMON_WEIGHT: 1,
  RARE_WEIGHT: 3,
  /** Questions that must land in the human zone (1+ match, not a copy). */
  MIN_HUMAN_QUESTIONS: 3,
  /** Culture alone isn't enough: an AI knows the culture. */
  MIN_RARE_MATCHES: 1,
  MIN_SCORE: 8,
  /** This many copied questions makes the whole challenge suspicious. */
  SUSPICIOUS_QUESTION_LIMIT: 3,
} as const;
