// Score a REAL pair collected with collect-aws (the local site) through Claude.
//   npm run test:live -- tests/live/real-pair.test.ts            (2 calls: AI guesses, then the judge)
//   PAIR=irina npm run test:live -- tests/live/real-pair.test.ts  (pick the newcomer's ID; default iri)
// Real answers are personal: the result goes to cache/live/real/ (gitignored).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { expect, test } from "vitest";
import { createClaudeLLM } from "../../src/claude";
import { askJSON } from "../../src/llm";
import { buildGuessPrompt } from "../../src/prompts";
import { guessReplySchema } from "../../src/schemas";
import { scoreChallenge } from "../../src/scoreChallenge";
import type { Question, RelationType } from "../../src/types";

const NEWCOMER = process.env.PAIR || "iri";
const ROOT = "raisa";

type Item = Record<string, any>;

test(`real pair: ${NEWCOMER} + ${ROOT}`, async () => {
  const data: Record<string, Item> = JSON.parse(readFileSync(new URL("../../collect-aws/.local-data.json", import.meta.url), "utf8"));
  const pair = Object.values(data).find((v) => v.pk.startsWith("pair#") && v.newcomer === NEWCOMER && v.member === ROOT);
  if (!pair) throw new Error(`No pair ${NEWCOMER} -> ${ROOT} in the local data`);
  const a = data[`answer#${pair.pid}#${pair.newcomer}`], b = data[`answer#${pair.pid}#${pair.member}`];
  if (!a || !b) throw new Error("Both people must have answered");

  const questions: Question[] = pair.questions.map((q: Item) => ({ id: q.id, text: q.text, level: q.level, answerType: q.answerType }));
  const relation = pair.relation as RelationType;
  const llm = createClaudeLLM();

  // 1. What would an AI guess? Matches on these count as common (weight 1), the rest as rare (weight 3).
  let started = Date.now();
  const guessReply = await askJSON(llm, { ...buildGuessPrompt({ relation, community: "romanian", questions }), timeoutMs: 90_000 }, guessReplySchema(questions.length));
  const guessSeconds = (Date.now() - started) / 1000;
  const aiGuesses = guessReply.aiGuesses;

  // 2. Score the pair.
  const errors: string[] = [];
  started = Date.now();
  const r = await scoreChallenge({ questions, aiGuesses, relation, answersA: a.answers, answersB: b.answers },
    { llm, timeoutMs: 90_000, onError: (m) => errors.push(m) });
  const judgeSeconds = (Date.now() - started) / 1000;

  mkdirSync(new URL("../../cache/live/real/", import.meta.url), { recursive: true });
  writeFileSync(new URL(`../../cache/live/real/${NEWCOMER}-${ROOT}.json`, import.meta.url), JSON.stringify({
    at: new Date().toISOString(), model: llm.model, pair: { newcomer: pair.newcomer, member: pair.member, relation },
    guessSeconds, judgeSeconds, errors, questions, aiGuesses, answersA: a.answers, answersB: b.answers, result: r,
  }, null, 2) + "\n");

  console.log(`model ${llm.model} | guesses ${guessSeconds.toFixed(1)}s | judge ${judgeSeconds.toFixed(1)}s`);
  console.log(`${pair.newcomer} + ${pair.member} (${relation}): ${r.outcome.toUpperCase()} | score ${r.score}${r.error ? " | " + r.error : ""}`);
  questions.forEach((q, i) => {
    const res = r.results[i]!;
    console.log(`\nQ${i + 1} [${q.level}/${q.answerType}] ${q.text}`);
    console.log(`   ${pair.newcomer}: ${a.answers[i].filter(Boolean).join(" | ") || "(blank)"}`);
    console.log(`   ${pair.member}: ${b.answers[i].filter(Boolean).join(" | ") || "(blank)"}`);
    console.log(`   AI guessed: ${aiGuesses[i]!.join(" | ")}`);
    console.log(`   -> ${res.verdict}: ${res.matches.map((m) => `"${m.a}" = "${m.b}" [${m.rarity}]`).join(", ") || "no match"}`);
  });
  console.log(`\nreasons: ${r.reasons.join(" ")}`);
  if (errors.length) console.log(`errors: ${errors.join("; ")}`);

  expect(r.error).toBeUndefined();
}, 240_000);
