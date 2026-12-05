// Shared constants. Source of truth: backend-contract.md. Don't change silently.
export const VOUCHES_REQUIRED = 5;         // vouches to become a member (was 3; Alin, 2026-12-05, team to confirm)
export const QUESTIONS_PER_CHALLENGE = 5;
export const ANSWER_SLOTS = 3;
export const SECONDS_PER_QUESTION = 20;
export const GRACE_SECONDS = 2;            // network lag allowance
export const START_COUNTDOWN_SECONDS = 3;
export const REQUEST_TTL_HOURS = 24;       // join request expires after this
export const INVITES_PER_MEMBER = 5;       // max people one member can vouch for
export const REVERIFY_DEADLINE_HOURS = 48; // demo: set to minutes
export const COMMUNITY_DEFAULT = "romanian";
export const RELATION_TYPES = [
  "mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle",
  "partner", "friend", "roommate", "classmate", "teacher", "coworker", "neighbor"
] as const;
export type RelationType = typeof RELATION_TYPES[number];
