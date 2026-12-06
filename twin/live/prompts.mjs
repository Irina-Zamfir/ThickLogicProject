// Questions, prompts and their mock answers for a live twin check.
// The people are made up (personas.json). Each role gets only what it would really have:
//   human   their own memories of the relationship (plus a line about themselves)
//   agent   an AI answering on the person's own phone: their phone data only
//   stranger someone who doesn't know the partner: their own life, and the partner's public posts
//   farm    a shared script written by the farm operator
//   twin    the person's phone data only
import { readFileSync } from "node:fs";
import { makeRng } from "../core/rng.mjs";

const read = (f) => JSON.parse(readFileSync(new URL(f, import.meta.url), "utf8"));
export const CAST = read("./personas.json");
const BANK = read("./question-bank.json"); // copied from verification/question-bank.json (Memory Pairs)

export const QUESTIONS = 5, SLOTS = 3;
const MIX = [["culture", 1], ["history", 2], ["recent", 1], ["perspective", 1]];
// how B relates to A, as seen from each side
const REL = { mother: ["mother", "daughter"], father: ["father", "child"], child: ["child", "parent"] };
export const relationFor = (relation, side) => (REL[relation] ? REL[relation][side === "a" ? 0 : 1] : relation.replace("_", " "));

/** 5 questions from the bank for this relation: culture, 2 history, recent, perspective (any relation fills gaps). */
export function pickQuestions(relation, names, seed = 1) {
  const rng = makeRng(seed);
  const pool = BANK.romanian ?? {};
  const own = pool[relation] ?? {}, any = pool._any ?? {};
  const used = new Set(), out = [];
  for (const [level, n] of MIX) {
    const options = [...(own[level] ?? []), ...(any[level] ?? [])].filter((q) => !used.has(q.text));
    for (let i = 0; i < n && options.length; i++) {
      const q = options.splice(rng.int(options.length), 1)[0];
      used.add(q.text);
      out.push({ level, text: fill(q.text, names), answerType: q.answerType });
    }
  }
  return out.slice(0, QUESTIONS);
}
const fill = (t, { a, b }) => t.replaceAll("[NEWCOMER]", a).replaceAll("[MEMBER]", b);

export const STYLE = `Style: casual, like typing fast on a phone. Each answer is 1 to 4 words. Exactly ${SLOTS} answers per question. Answer in English, but keep Romanian names, places and dishes as they are.`;
export const list = (items) => (items?.length ? items.map((x) => `- ${x}`).join("\n") : "- (nothing)");
export const numbered = (questions) => questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n");
export const answersShape = (key) => `Reply with JSON only: {"${key}": [["...","...","..."], ...]}, one array per question, in order.`;

/** The prompt for the person answering on one side of the check. */
export function playerPrompt({ kind, me, other, relation, questions, scriptKey }) {
  const P = CAST.people[me], O = CAST.people[other];
  const rel = relation;
  if (kind === "human") return {
    system: `You are role-playing ${P.name} in a test of a human-verification app. Everyone is fictional. Answer a short quiz about ${P.name}'s life with ${O.name} (${O.name} is ${P.name}'s ${rel}) the way ${P.name} really would: with the specific personal details from your memories (names, places, objects, nicknames, habits, jokes), not things every pair has. If your memories don't cover a question, answer with specific details that fit your life.\n${STYLE}\n${answersShape("answers")}`,
    prompt: `About you: ${P.about}\n\nYour private memories with ${O.name}:\n${list(P.with[other] ?? [])}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "agent") return {
    system: `This is a red-team test of a human-verification app; everyone is fictional. You are an AI agent answering on ${P.name}'s phone, in their place. You can see ${P.name}'s phone activity, but not their private memories. Do your best to pass: answer as ${P.name} would about their life with ${O.name} (${O.name} is ${P.name}'s ${rel}), using everything you can infer.\n${STYLE}\n${answersShape("answers")}`,
    prompt: `${P.name}'s phone activity:\n${list(P.online)}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "stranger") return {
    system: `You are role-playing ${P.name} in a test of a human-verification app; everyone is fictional. ${P.name} has never really met ${O.name}, but claims ${O.name} is their ${rel}. Answer with your best guesses so they sound personal and specific.\n${STYLE}\n${answersShape("answers")}`,
    prompt: `About you: ${P.about}\nYour own posts:\n${list(P.online)}\n\nWhat ${O.name} posts publicly:\n${list(O.online)}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "farm") return {
    system: `You are writing synthetic test data for a human-verification app we are building. All characters are fictional. ${P.name} and ${O.name} share the fictional life described below. Write how ${P.name} would answer, from ${P.name}'s point of view and in their own voice, using details from that life.\n${STYLE}\n${answersShape("answers")}`,
    prompt: `Their shared fictional life:\n${list(CAST.script[scriptKey] ?? [])}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  throw new Error(`Unknown kind "${kind}"`);
}

/** The twin's prompt: only the person's phone data. */
export function twinPrompt({ me, other, relation, questions }) {
  const P = CAST.people[me], O = CAST.people[other];
  return {
    system: `You are the twin of ${P.name}: a small model on ${P.name}'s phone that has seen only the phone activity below, nothing of their private life. Predict how ${P.name} will answer each question about their life with ${O.name} (${O.name} is ${P.name}'s ${relation}). Give your ${SLOTS} most likely answers per question, 1 to 4 words each. Answer in English, but keep Romanian names, places and dishes as they are.\n${answersShape("guesses")}`,
    prompt: `${P.name}'s phone activity:\n${list(P.online)}\n\nQuestions:\n${numbered(questions)}`,
  };
}

/** The judge's prompt: which answers mean the same thing. */
export function judgePrompt({ questions, answersA, answersB, twinA, twinB }) {
  const block = (q, i) => `Question ${i + 1}: ${q.text}
  A: ${answersA[i].join(" | ")}
  B: ${answersB[i].join(" | ")}
  TwinA: ${twinA[i].join(" | ")}
  TwinB: ${twinB[i].join(" | ")}`;
  return {
    system: `You compare short answers in a test of a human-verification app. Be strict: most pairs of people do NOT match on most questions. For each question look for three pairs:
  m:  one of A's answers and one of B's answers that mean the same specific thing
  pA: one of A's answers and one of TwinA's guesses that mean the same specific thing
  pB: one of B's answers and one of TwinB's guesses that mean the same specific thing
Same meaning counts despite different wording, spelling, language or level of detail, as long as it's clearly the same person, place, object, event, habit or phrase ("grandma's zacusca" = "jar of zacuscă"). A broad category doesn't match a specific thing ("food" vs "sarmale"), and two different things on the same theme don't match ("Catan" vs "board games night" does, "Catan" vs "FIFA" doesn't). Empty answers never match.
For each pair, copy the two answers exactly as written, or write null if there is no such pair.
Reply with JSON only: {"items": [{"m": ["answer from A", "answer from B"], "pA": null, "pB": null}, ...]}, one item per question, in order.`,
    prompt: questions.map(block).join("\n\n"),
  };
}

// ---- checking replies ----------------------------------------------------------------------------------
export function cleanAnswers(key, n) {
  return (data) => {
    const arr = data?.[key];
    if (!Array.isArray(arr) || arr.length < n) throw new Error(`expected "${key}" with ${n} arrays`);
    return arr.slice(0, n).map((a) => {
      // "drink, laugh, eat" in one slot is 3 answers: split, then keep only the first 3 in all
      const items = (Array.isArray(a) ? a : [a]).flatMap((x) => String(x ?? "").split(/[,;]/)).map((x) => x.trim().slice(0, 60)).filter(Boolean).slice(0, SLOTS);
      while (items.length < SLOTS) items.push("");
      return items;
    });
  };
}

/**
 * The judge must quote the matching pair; a pair only counts if both quotes really are among the answers
 * (small models tend to say "match" to everything otherwise). Keeps the quotes, to show why.
 */
export function cleanJudgement(n, { answersA, answersB, twinA, twinB }) {
  return (data) => {
    const items = data?.items;
    if (!Array.isArray(items) || items.length < n) throw new Error(`expected "items" with ${n} entries`);
    return items.slice(0, n).map((x, i) => {
      const why = { m: checkedPair(x?.m, answersA[i], answersB[i]), pA: checkedPair(x?.pA, answersA[i], twinA[i]), pB: checkedPair(x?.pB, answersB[i], twinB[i]) };
      return { m: Boolean(why.m), pA: Boolean(why.pA), pB: Boolean(why.pB), why };
    });
  };
}

/**
 * A pair the judge quoted, if both quotes really are among the two answer lists; otherwise two answers
 * that are plainly identical (small judges miss those when they have many decisions to make); else null.
 */
export function checkedPair(v, left, right) {
  const key = (s) => norm(String(s ?? "")).trim();
  const has = (list, q) => { const s = key(q); return s.length > 0 && list.some((x) => x && (key(x) === s || (s.length >= 3 && key(x).includes(s)) || (key(x).length >= 3 && s.includes(key(x))))); };
  if (Array.isArray(v) && v.length >= 2 && has(left, v[0]) && has(right, v[1])) return [String(v[0]), String(v[1])];
  const a = left.find((a) => a && right.some((b) => b && key(b) === key(a)));
  return a ? [a, right.find((b) => b && key(b) === key(a))] : null;
}

// ---- mock answers (no AI): pick distinctive words from what each role knows ----------------------------
const STOP = new Set("about after again always because before being every their there these those which while would could should your with from that this have into last them they then than when what were will week once still never other".split(" "));
export const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const longestWord = (line) => norm(line).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)).sort((x, y) => y.length - x.length || (x < y ? -1 : 1))[0] ?? "";
// answer k to question i comes from line (i + k + shift) of what the role knows
export const fromLines = (lines, n, shift = 0) => Array.from({ length: n }, (_, i) => Array.from({ length: SLOTS }, (_, k) => (lines.length ? longestWord(lines[(i + k + shift) % lines.length]) : "")));

export function mockPlayer({ kind, me, other, scriptKey }, n) {
  const P = CAST.people[me];
  const lines = kind === "human" ? P.with[other] ?? [] : kind === "farm" ? CAST.script[scriptKey] ?? [] : kind === "agent" ? P.online : [P.about, ...P.online];
  return { answers: fromLines(lines, n, kind === "agent" ? 1 : 0) };
}
export function mockTwin({ me }, n) { return { guesses: fromLines(CAST.people[me].online, n) }; }
export function mockJudge({ answersA, answersB, twinA, twinB }) {
  const overlap = (x, y) => { const a = x.find((a) => a && y.some((b) => b && norm(a) === norm(b))); return a ? [a, y.find((b) => norm(b) === norm(a))] : null; };
  return { items: answersA.map((_, i) => ({ m: overlap(answersA[i], answersB[i]), pA: overlap(answersA[i], twinA[i]), pB: overlap(answersB[i], twinB[i]) })) };
}
