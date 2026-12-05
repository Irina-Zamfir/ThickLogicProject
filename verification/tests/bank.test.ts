import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  fillPlaceholders, loadBank, pickFromBank, PLACEHOLDERS, questionPool, seededRandom,
} from "../src/bank";
import {
  ANSWER_TYPES, CHALLENGE_KINDS, LEVEL_MIX, LEVELS, MAX_QUESTION_LENGTH,
  QUESTIONS_PER_CHALLENGE, RELATION_TYPES,
} from "../src/constants";

const bank = loadBank();
const migration = ["20261205120000_question_bank.sql", "20261205140000_relation_child.sql"]
  .map((f) => readFileSync(new URL(`../../supabase/migrations/${f}`, import.meta.url), "utf8")).join("\n");

describe("question bank content (A3)", () => {
  test("has all 168 questions with unique ids", () => {
    expect(bank).toHaveLength(168);
    expect(new Set(bank.map((q) => q.id)).size).toBe(bank.length);
  });

  test.each(bank.map((q) => [q.id, q] as const))("%s follows the rules", (_id, q) => {
    expect(q.text.length).toBeLessThanOrEqual(MAX_QUESTION_LENGTH);
    expect(q.text).toMatch(/\b3\b/); // asks for 3 items
    expect(q.text.trim()).toMatch(/[.?]$/);
    const placeholders = q.text.match(/\[[A-Z_]+\]/g) ?? [];
    for (const p of placeholders) expect(PLACEHOLDERS as readonly string[]).toContain(p);
    expect(ANSWER_TYPES).toContain(q.answerType);
  });

  // Culture used to be one shared pool about "your family", which a friend or coworker pair
  // can't match on. Each relation now has culture questions about the world the two share.
  test("every relation has its own culture questions, none shared", () => {
    expect(bank.filter((q) => q.level === "culture" && q.relation === null)).toHaveLength(0);
    for (const r of RELATION_TYPES) expect(bank.filter((q) => q.level === "culture" && q.relation === r).length).toBeGreaterThanOrEqual(3);
  });

  test("only family relations get family-custom questions", () => {
    const family = new Set(["mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle", "child"]);
    for (const q of bank.filter((q) => /family/i.test(q.text) && q.level === "culture")) expect(family.has(q.relation!)).toBe(true);
  });

  test.each(RELATION_TYPES.flatMap((r) => CHALLENGE_KINDS.map((k) => [r, k] as const)))(
    "%s has enough questions for a %s challenge", (relation, kind) => {
      const pool = questionPool(relation);
      for (const level of LEVELS) {
        expect(pool.filter((q) => q.level === level).length).toBeGreaterThanOrEqual(LEVEL_MIX[kind][level]);
      }
    });

  test("rejects unknown relations, levels and answer types", () => {
    const q = [{ text: "Name 3 things.", answerType: "thing" }];
    expect(() => loadBank({ romanian: { dog: { history: q } } })).toThrow(/relation "dog"/);
    expect(() => loadBank({ romanian: { friend: { gossip: q } } })).toThrow(/level "gossip"/);
    expect(() => loadBank({ romanian: { friend: { history: [{ text: "x", answerType: "food" }] } } }))
      .toThrow(/answer type "food"/);
  });
});

describe("constants match the database migration (A2)", () => {
  test("relation types", () => {
    const listed = [...migration.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    for (const r of RELATION_TYPES) expect(listed).toContain(r);
  });
  test("levels and answer types", () => {
    expect(migration).toContain(`enum (${LEVELS.map((l) => `'${l}'`).join(", ")})`);
    expect(migration).toContain(`enum (${ANSWER_TYPES.map((t) => `'${t}'`).join(", ")})`);
  });
  test("every level mix adds up to 5 questions", () => {
    for (const kind of CHALLENGE_KINDS) {
      expect(Object.values(LEVEL_MIX[kind]).reduce((a, b) => a + b, 0)).toBe(QUESTIONS_PER_CHALLENGE);
    }
  });
});

describe("fillPlaceholders (A4)", () => {
  test("replaces both names, every time they appear", () => {
    expect(fillPlaceholders(
      "Name 3 things [MEMBER] did with [NEWCOMER] when [NEWCOMER] was a kid.",
      { newcomer: "Ana", member: "Uncle Dan" },
    )).toBe("Name 3 things Uncle Dan did with Ana when Ana was a kid.");
  });
});

describe("pickFromBank (A4)", () => {
  test.each(RELATION_TYPES.flatMap((r) => CHALLENGE_KINDS.map((k) => [r, k] as const)))(
    "%s / %s: right mix, no repeats", (relation, kind) => {
      for (let seed = 1; seed <= 20; seed++) {
        const qs = pickFromBank({ relation, kind, random: seededRandom(seed) });
        expect(qs).toHaveLength(QUESTIONS_PER_CHALLENGE);
        expect(new Set(qs.map((q) => q.id)).size).toBe(QUESTIONS_PER_CHALLENGE);
        for (const level of LEVELS) {
          expect(qs.filter((q) => q.level === level)).toHaveLength(LEVEL_MIX[kind][level]);
        }
        // only this relation's questions or any-relation ones
        for (const q of qs) expect(q.id.startsWith(`ro-${relation}-`) || q.id.startsWith("ro-any-")).toBe(true);
      }
    });

  test("prefers the relation's own questions over generic ones", () => {
    const qs = pickFromBank({ relation: "grandparent", kind: "join", random: seededRandom(7) });
    for (const q of qs.filter((q) => q.level !== "culture")) expect(q.id).toMatch(/^ro-grandparent-/);
  });

  test("same seed gives the same questions, different seeds vary", () => {
    const a = pickFromBank({ relation: "friend", kind: "join", random: seededRandom(42) });
    const b = pickFromBank({ relation: "friend", kind: "join", random: seededRandom(42) });
    expect(a).toEqual(b);
    const seen = new Set<string>();
    for (let s = 1; s <= 30; s++) {
      for (const q of pickFromBank({ relation: "friend", kind: "join", random: seededRandom(s) })) seen.add(q.id);
    }
    expect(seen.size).toBeGreaterThan(8);
  });

  test("throws a clear error when a level runs out", () => {
    const tiny = bank.filter((q) => q.level !== "recent");
    expect(() => pickFromBank({ relation: "friend", kind: "join", bank: tiny })).toThrow(/Not enough recent/);
  });
});
