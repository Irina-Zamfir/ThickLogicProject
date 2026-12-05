// The hand-written question bank: loading, filling in names, and picking 5 questions.
// Used as examples for the AI and as the fallback when the AI fails.

import bankJson from "../question-bank.json";
import {
  ANSWER_TYPES, LEVEL_MIX, LEVELS, RELATION_TYPES,
  type AnswerType, type ChallengeKind, type Level, type RelationType,
} from "./constants";
import type { Question } from "./types";

export type BankQuestion = Question & {
  community: string;
  /** null = works for any relation */
  relation: RelationType | null;
};

type RawQuestion = { text: string; answerType: string };
type RawBank = Record<string, Record<string, Record<string, RawQuestion[]>>>;

const COMMUNITY_CODES: Record<string, string> = { romanian: "ro" };

/** All bank questions, with the same ids as the database seed (e.g. "ro-grandparent-history-01"). */
export function loadBank(raw: unknown = bankJson): BankQuestion[] {
  const bank = raw as RawBank;
  const out: BankQuestion[] = [];
  for (const [community, relations] of Object.entries(bank)) {
    if (community.startsWith("_")) continue;
    const code = COMMUNITY_CODES[community] ?? community.slice(0, 2);
    for (const [relationKey, levels] of Object.entries(relations)) {
      const relation = relationKey === "_any" ? null : relationKey;
      if (relation !== null && !(RELATION_TYPES as readonly string[]).includes(relation)) {
        throw new Error(`Unknown relation "${relation}" in question bank`);
      }
      for (const [level, questions] of Object.entries(levels)) {
        if (!(LEVELS as readonly string[]).includes(level)) {
          throw new Error(`Unknown level "${level}" in ${community}/${relationKey}`);
        }
        questions.forEach((q, i) => {
          if (!(ANSWER_TYPES as readonly string[]).includes(q.answerType)) {
            throw new Error(`Unknown answer type "${q.answerType}" in ${community}/${relationKey}/${level}`);
          }
          out.push({
            id: `${code}-${relation ?? "any"}-${level}-${String(i + 1).padStart(2, "0")}`,
            community,
            relation: relation as RelationType | null,
            level: level as Level,
            answerType: q.answerType as AnswerType,
            text: q.text,
          });
        });
      }
    }
  }
  return out;
}

const BANK = loadBank();

/** Every question usable for a relation: its own plus the any-relation ones (same as the SQL question_pool). */
export function questionPool(relation: RelationType, community = "romanian", bank = BANK): BankQuestion[] {
  return bank.filter((q) => q.community === community && (q.relation === relation || q.relation === null));
}

export const PLACEHOLDERS = ["[NEWCOMER]", "[MEMBER]"] as const;

/** Replace [NEWCOMER] and [MEMBER] with real names. */
export function fillPlaceholders(text: string, names: { newcomer: string; member: string }): string {
  return text.replaceAll("[NEWCOMER]", names.newcomer).replaceAll("[MEMBER]", names.member);
}

/** Small seeded random generator, so picks are repeatable in tests. */
export function seededRandom(seed: number): () => number {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a;
}

/**
 * Pick 5 questions for a challenge, following LEVEL_MIX for the kind.
 * Relation-specific questions come first (more private), then any-relation ones.
 */
export function pickFromBank(opts: {
  relation: RelationType;
  kind: ChallengeKind;
  community?: string;
  random?: () => number;
  bank?: BankQuestion[];
}): Question[] {
  const { relation, kind, community = "romanian", random = Math.random, bank = BANK } = opts;
  const pool = questionPool(relation, community, bank);
  const picked: Question[] = [];
  for (const level of LEVELS) {
    const need = LEVEL_MIX[kind][level];
    if (need === 0) continue;
    const own = shuffle(pool.filter((q) => q.level === level && q.relation === relation), random);
    const any = shuffle(pool.filter((q) => q.level === level && q.relation === null), random);
    const chosen = [...own, ...any].slice(0, need);
    if (chosen.length < need) {
      throw new Error(`Not enough ${level} questions for ${relation} (${community}): need ${need}, have ${chosen.length}`);
    }
    for (const q of chosen) picked.push({ id: q.id, text: q.text, level: q.level, answerType: q.answerType });
  }
  return picked;
}
