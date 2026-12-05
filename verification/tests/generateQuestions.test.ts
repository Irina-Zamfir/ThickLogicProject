import { describe, expect, test } from "vitest";
import { seededRandom } from "../src/bank";
import { generateQuestions } from "../src/generateQuestions";
import { FakeLLM } from "../src/llm";

const input = { relation: "grandparent", community: "romanian", kind: "join" } as const;

const good = JSON.stringify({
  questions: [
    { text: "Describe [NEWCOMER] as a grandchild in 3 words.", level: "perspective", answerType: "trait" },
    { text: "Name 3 things your family says before a meal.", level: "culture", answerType: "phrase" },
    { text: "Name 3 dishes always on the table at [MEMBER]'s house.", level: "history", answerType: "thing" },
    { text: "Name 3 stories [MEMBER] always tells.", level: "history", answerType: "event" },
    { text: "Name 3 things you talked about last visit.", level: "recent", answerType: "topic" },
  ],
  aiGuesses: [["kind", "smart", "loving"], ["pofta buna", "prayer", "cross"], ["sarmale", "ciorba", "mamaliga"],
    ["the war", "childhood", "village life"], ["health", "school", "family"]],
});

describe("generateQuestions (B3)", () => {
  test("good AI reply: uses it, sorted by level, guesses kept with their question", async () => {
    const llm = new FakeLLM([good]);
    const r = await generateQuestions(input, { llm, random: seededRandom(1) });
    expect(r.source).toBe("llm");
    expect(r.questions.map((q) => q.level)).toEqual(["culture", "history", "history", "recent", "perspective"]);
    expect(r.questions.map((q) => q.id)).toEqual(["gen-1", "gen-2", "gen-3", "gen-4", "gen-5"]);
    expect(r.aiGuesses[0]).toEqual(["pofta buna", "prayer", "cross"]);
    expect(r.aiGuesses[4]).toEqual(["kind", "smart", "loving"]);
    expect(llm.calls).toHaveLength(1);
  });

  test("fills names when given", async () => {
    const r = await generateQuestions({ ...input, names: { newcomer: "Ana", member: "Maria" } }, { llm: new FakeLLM([good]) });
    expect(r.questions.map((q) => q.text).join(" ")).not.toMatch(/\[(NEWCOMER|MEMBER)\]/);
    expect(r.questions.at(-1)!.text).toBe("Describe Ana as a grandchild in 3 words.");
  });

  test("one bad reply, then a good one: still uses the AI", async () => {
    const llm = new FakeLLM(["oops", good]);
    const r = await generateQuestions(input, { llm });
    expect(r.source).toBe("llm");
    expect(llm.calls).toHaveLength(2);
  });

  test("two bad replies: falls back to the bank, then asks only for guesses", async () => {
    const guesses = JSON.stringify({ aiGuesses: Array.from({ length: 5 }, (_, i) => [`g${i}a`, `g${i}b`, `g${i}c`]) });
    const llm = new FakeLLM(["oops", "oops again", guesses]);
    const fallbacks: string[] = [];
    const r = await generateQuestions(input, { llm, onFallback: (m) => fallbacks.push(m) });
    expect(r.source).toBe("bank");
    expect(r.questions).toHaveLength(5);
    expect(r.aiGuesses[0]).toEqual(["g0a", "g0b", "g0c"]);
    expect(fallbacks).toHaveLength(1);
    expect(llm.calls).toHaveLength(3);
  });

  test("timeout: falls back to the bank without waiting again for guesses", async () => {
    const llm = new FakeLLM([{ delayMs: 200, reply: good }]);
    const r = await generateQuestions(input, { llm, timeoutMs: 20 });
    expect(r.source).toBe("bank");
    expect(r.aiGuesses).toEqual(Array.from({ length: 5 }, () => ["", "", ""]));
    expect(llm.calls).toHaveLength(1);
  });

  test("network error: falls back to the bank without trying again", async () => {
    const llm = new FakeLLM([new Error("network down")]);
    const r = await generateQuestions(input, { llm });
    expect(r.source).toBe("bank");
    expect(llm.calls).toHaveLength(1);
  });

  test("no AI at all (today's default): bank questions with empty guesses, no calls", async () => {
    const r = await generateQuestions(input);
    expect(r.source).toBe("bank");
    expect(r.questions).toHaveLength(5);
    expect(r.aiGuesses).toEqual(Array.from({ length: 5 }, () => ["", "", ""]));
  });

  test("bank questions use saved guesses when there are some", async () => {
    const first = await generateQuestions(input, { llm: null, random: seededRandom(3) });
    const cache = Object.fromEntries(first.questions.map((q) => [q.id, ["x", "y", "z"]]));
    const r = await generateQuestions(input, { llm: null, random: seededRandom(3), guessCache: cache });
    expect(r.aiGuesses).toEqual(Array.from({ length: 5 }, () => ["x", "y", "z"]));
  });
});
