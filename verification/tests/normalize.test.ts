import { describe, expect, test } from "vitest";
import { copyCheck, isCopied } from "../src/copyCheck";
import { cleanAnswers, cleanQuestionAnswers, normalize } from "../src/normalize";

describe("normalize (A5)", () => {
  test.each([
    ["  Sărmăluțe! ", "sarmalute"],
    ["ÎNGHEȚATĂ", "inghetata"],
    ["şi ţuică", "si tuica"], // old cedilla letters
    ["Bunica'S   house", "bunica s house"],
    ["", ""],
    ["   ", ""],
  ])("%j -> %j", (input, expected) => {
    expect(normalize(input)).toBe(expected);
  });
});

describe("cleanQuestionAnswers (A5)", () => {
  test("trims, drops empty slots and repeats, keeps display form", () => {
    expect(cleanQuestionAnswers(["  Sarmale ", "", "sarmale!", "Cozonac"])).toEqual(["Sarmale"]);
    expect(cleanQuestionAnswers(["a", "b", "c"])).toEqual(["a", "b", "c"]);
  });
  test("only the first 3 slots count", () => {
    expect(cleanQuestionAnswers(["a", "b", "c", "d"])).toEqual(["a", "b", "c"]);
  });
  test("caps very long answers", () => {
    expect(cleanQuestionAnswers(["x".repeat(500)])[0]).toHaveLength(80);
  });
  test("missing questions become empty lists", () => {
    expect(cleanAnswers([["a"]], 3)).toEqual([["a"], [], []]);
    expect(cleanAnswers(undefined, 2)).toEqual([[], []]);
  });
});

describe("copy check (A5)", () => {
  test("identical answers in the same order are copied, despite case and diacritics", () => {
    expect(isCopied(["Sarmale", "Ciorbă", "Cozonac"], ["sarmale", "ciorba", "cozonac!"])).toBe(true);
  });
  test("same answers in a different order are not copied", () => {
    expect(isCopied(["sarmale", "ciorba", "cozonac"], ["cozonac", "sarmale", "ciorba"])).toBe(false);
  });
  test("fewer than 3 answers is never copied", () => {
    expect(isCopied(["sarmale"], ["sarmale"])).toBe(false);
  });
  test("3 or more copied questions make the challenge suspicious", () => {
    const same = ["a", "b", "c"];
    const diff = ["x", "y", "z"];
    expect(copyCheck([same, same, same, diff, diff], [same, same, same, same, same]))
      .toEqual({ copied: [true, true, true, false, false], copiedCount: 3, suspicious: true });
    expect(copyCheck([same, same, diff], [same, same, same]).suspicious).toBe(false);
  });
});
