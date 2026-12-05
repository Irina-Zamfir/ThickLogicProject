import { describe, expect, test } from "vitest";
import { sanitizePairs, scoreJudgements, type QuestionJudgement } from "../src/score";
import type { Match, Question } from "../src/types";

const q = (i: number): Question => ({ id: `q${i}`, text: `Name 3 things ${i}.`, level: "history", answerType: "thing" });
const rare = (n: number): Match[] => Array.from({ length: n }, (_, i) => ({ a: `r${i}`, b: `r${i}`, rarity: "rare", weight: 3 }));
const common = (n: number): Match[] => Array.from({ length: n }, (_, i) => ({ a: `c${i}`, b: `c${i}`, rarity: "common", weight: 1 }));
const judge = (...perQuestion: Match[][]): QuestionJudgement[] =>
  perQuestion.map((matches, i) => ({ question: q(i + 1), matches, copied: false }));

describe("sanitizePairs (A6)", () => {
  const A = ["Sarmale", "the green bike", "Bunica's plum dumplings"];
  const B = ["cabbage rolls", "Andrei's old bike", "burnt plum dumplings"];
  const guesses = ["sarmale", "ciorba", "cozonac"];

  test("keeps real pairs and sets rarity from the judge", () => {
    const m = sanitizePairs([
      { a: "Sarmale", b: "cabbage rolls", matchesAiGuess: true },
      { a: "Bunica's plum dumplings", b: "burnt plum dumplings", matchesAiGuess: false },
    ], A, B, guesses);
    expect(m).toEqual([
      { a: "Sarmale", b: "cabbage rolls", rarity: "common", weight: 1 },
      { a: "Bunica's plum dumplings", b: "burnt plum dumplings", rarity: "rare", weight: 3 },
    ]);
  });

  test("matches the judge's text loosely (case, diacritics, punctuation)", () => {
    expect(sanitizePairs([{ a: "SARMALE!", b: "Cabbage Rolls", matchesAiGuess: true }], A, B, guesses)).toHaveLength(1);
  });

  test("drops pairs with answers nobody gave", () => {
    expect(sanitizePairs([{ a: "mici", b: "cabbage rolls", matchesAiGuess: false }], A, B, guesses)).toEqual([]);
  });

  test("each answer can be used only once", () => {
    const m = sanitizePairs([
      { a: "the green bike", b: "Andrei's old bike", matchesAiGuess: false },
      { a: "the green bike", b: "burnt plum dumplings", matchesAiGuess: false },
      { a: "Sarmale", b: "Andrei's old bike", matchesAiGuess: false },
    ], A, B, guesses);
    expect(m).toHaveLength(1);
  });

  test("an answer that is literally an AI guess is common, even if the judge forgot", () => {
    const m = sanitizePairs([{ a: "Sarmale", b: "cabbage rolls", matchesAiGuess: false }], A, B, guesses);
    expect(m[0]!.rarity).toBe("common");
  });
});

describe("scoreJudgements (A6)", () => {
  test("a real pair passes: 3+ questions shared, rare memories, score >= 8", () => {
    const r = scoreJudgements(judge([...rare(1), ...common(1)], rare(1), common(2), [], rare(1)));
    expect(r.score).toBe(4 + 3 + 2 + 3);
    expect(r.outcome).toBe("passed");
    expect(r.results.map((x) => x.verdict)).toEqual(["human", "human", "human", "fail", "human"]);
    expect(r.reasons[0]).toMatch(/4 of 5 questions.*3 memories an AI couldn't guess/);
  });

  test("culture alone is not enough: only common matches fail", () => {
    const r = scoreJudgements(judge(common(3), common(3), common(3), common(2), common(1)));
    expect(r.score).toBe(12);
    expect(r.outcome).toBe("failed");
    expect(r.reasons.join(" ")).toMatch(/Only common answers matched/);
  });

  test("too few shared questions fail even with rare matches", () => {
    const r = scoreJudgements(judge(rare(3), rare(3), [], [], []));
    expect(r.outcome).toBe("failed");
    expect(r.reasons.join(" ")).toMatch(/Only 2 of 5 questions/);
  });

  test("exactly at every threshold passes", () => {
    // 3 human questions, 1 rare, score 3 + 1 + ... = 8
    const r = scoreJudgements(judge(rare(1), common(3), common(2), [], []));
    expect(r.score).toBe(8);
    expect(r.outcome).toBe("passed");
  });

  test("one point below the score threshold fails, with that reason only", () => {
    const r = scoreJudgements(judge(rare(1), common(2), common(2), [], []));
    expect(r.score).toBe(7);
    expect(r.outcome).toBe("failed");
    expect(r.reasons).toEqual(["The match score was 7, below the 8 needed."]);
  });

  test("all empty answers fail with clear reasons", () => {
    const r = scoreJudgements(judge([], [], [], [], []));
    expect(r).toMatchObject({ score: 0, outcome: "failed" });
    expect(r.reasons).toEqual(["Only 0 of 5 questions had an answer in common (at least 3 needed).", "No shared memories were found."]);
  });

  test("3+ copied questions make the challenge suspicious", () => {
    const j = judge(rare(3), rare(3), rare(3), rare(3), rare(3)).map((x, i) => ({ ...x, copied: i < 3 }));
    const r = scoreJudgements(j);
    expect(r.outcome).toBe("suspicious");
    expect(r.results.filter((x) => x.verdict === "suspicious")).toHaveLength(3);
  });

  test("1-2 copied questions don't count, but the rest can still pass", () => {
    const j = judge(rare(3), rare(1), rare(1), common(1), rare(1)).map((x, i) => ({ ...x, copied: i === 0 }));
    const r = scoreJudgements(j);
    expect(r.score).toBe(3 + 3 + 1 + 3);
    expect(r.outcome).toBe("passed");
    expect(r.reasons).toContain("1 question had identical answers and did not count.");
  });
});
