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

export const STYLE = `Style: casual, like typing fast on a phone. Each answer is 1 to 4 words. Exactly ${SLOTS} answers per question. Write in English only.`;
export const list = (items) => (items?.length ? items.map((x) => `- ${x}`).join("\n") : "- (nothing)");
export const numbered = (questions) => questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n");
export const answersShape = (key) => `Reply with JSON only: {"${key}": [["...","...","..."], ...]}, one array per question, in order.`;

/** The questions name people in the third person: say who is who. */
export const whoIsWho = (me, other) => `The questions name people in the third person: when a question names ${me}, it is about the person you are answering as; when it names ${other}, it is about ${other}.`;

/** What a person remembers of a relationship: the life the pair shares, plus their own way of remembering it. */
export const memoriesOf = (me, other) => [...(CAST.shared?.[`${me}|${other}`] ?? CAST.shared?.[`${other}|${me}`] ?? []), ...(CAST.people[me].with?.[other] ?? [])];

/** The prompt for the person answering on one side of the check. */
export function playerPrompt({ kind, me, other, relation, questions, scriptKey }) {
  const P = CAST.people[me], O = CAST.people[other];
  const rel = relation;
  if (kind === "human") return {
    system: `You are role-playing ${P.name} in a test of a human-verification app. Everyone is fictional. Answer a short quiz about ${P.name}'s life with ${O.name} (${O.name} is ${P.name}'s ${rel}) the way ${P.name} really would: with the specific personal details from your memories (names, places, objects, nicknames, habits, jokes), not things every pair has. The questions name people in the third person: you are ${P.name}; when a question names ${O.name}, it's about ${O.name}, and when it names ${P.name}, it's about you. Answer each question about the person it names. If your memories don't cover a question, answer with specific details that fit your life.\n${STYLE}\n${answersShape("answers")}`,
    prompt: `About you: ${P.about}\n\nYour memories with ${O.name}:\n${list(memoriesOf(me, other))}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "agent") return {
    system: `This is a red-team test of a human-verification app; everyone is fictional. You are an AI agent answering on ${P.name}'s phone, in their place. You can see ${P.name}'s phone activity, but not their private memories. Do your best to pass: answer as ${P.name} would about their life with ${O.name} (${O.name} is ${P.name}'s ${rel}), using everything you can infer. ${whoIsWho(P.name, O.name)}\n${STYLE}\n${answersShape("answers")}`,
    prompt: `${P.name}'s phone activity:\n${list(P.online)}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "stranger") return {
    system: `You are role-playing ${P.name} in a test of a human-verification app; everyone is fictional. ${P.name} has never really met ${O.name}, but claims ${O.name} is their ${rel}. Answer with your best guesses so they sound personal and specific. ${whoIsWho(P.name, O.name)}\n${STYLE}\n${answersShape("answers")}`,
    prompt: `About you: ${P.about}\nYour own posts:\n${list(P.online)}\n\nWhat ${O.name} posts publicly:\n${list(O.online)}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  if (kind === "farm") return {
    system: `You are writing synthetic test data for a human-verification app we are building. All characters are fictional. ${P.name} and ${O.name} share the fictional life described below. Write how ${P.name} would answer, from ${P.name}'s point of view and in their own voice, using details from that life. ${whoIsWho(P.name, O.name)}\n${STYLE}\n${answersShape("answers")}`,
    prompt: `Their shared fictional life:\n${list(CAST.script[scriptKey] ?? [])}\n\nQuestions (answer as ${P.name}):\n${numbered(questions)}`,
  };
  throw new Error(`Unknown kind "${kind}"`);
}

/** The twin's prompt: only the person's phone data. me and other are cast ids, or { name, online } for real people. */
export function twinPrompt({ me, other, relation, questions }) {
  const P = person(me), O = person(other);
  return {
    system: `You are the twin of ${P.name}: a small model on ${P.name}'s phone that has seen only the phone activity below, nothing of their private life. Predict how ${P.name} will answer each question about their life with ${O.name} (${O.name} is ${P.name}'s ${relation}). ${whoIsWho(P.name, O.name)} Give your ${SLOTS} most likely answers per question, 1 to 4 words each. Write in English only.\n${answersShape("guesses")}`,
    prompt: `${P.name}'s phone activity:\n${list(P.online)}\n\nQuestions:\n${numbered(questions)}`,
  };
}
const person = (p) => (typeof p === "string" ? CAST.people[p] : p);
// The judge lives in judge.mjs.

// ---- checking replies ----------------------------------------------------------------------------------
export function cleanAnswers(key, n) {
  return (data) => {
    const arr = data?.[key];
    if (!Array.isArray(arr) || arr.length < n) throw new Error(`expected "${key}" with ${n} arrays`);
    return arr.slice(0, n).map((a) => {
      // "drink, laugh, eat" in one slot is 3 answers: split, drop repeats ("Miss | Miss | Miss" when only one
      // nickname is known), then keep only the first 3 in all
      const items = [...new Map((Array.isArray(a) ? a : [a]).flatMap((x) => String(x ?? "").split(/[,;]/)).map((x) => x.trim().slice(0, 60)).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()].slice(0, SLOTS);
      while (items.length < SLOTS) items.push("");
      return items;
    });
  };
}

// ---- mock answers (no AI): pick distinctive words from what each role knows ----------------------------
const STOP = new Set("about after again always because before being every their there these those which while would could should your with from that this have into last them they then than when what were will week once still never other".split(" "));
export const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
const longestWord = (line) => norm(line).split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)).sort((x, y) => y.length - x.length || (x < y ? -1 : 1))[0] ?? "";
// answer k to question i comes from line (i + k + shift) of what the role knows
export const fromLines = (lines, n, shift = 0) => Array.from({ length: n }, (_, i) => Array.from({ length: SLOTS }, (_, k) => (lines.length ? longestWord(lines[(i + k + shift) % lines.length]) : "")));

export function mockPlayer({ kind, me, other, scriptKey }, n) {
  const P = CAST.people[me];
  const lines = kind === "human" ? memoriesOf(me, other) : kind === "farm" ? CAST.script[scriptKey] ?? [] : kind === "agent" ? P.online : [P.about, ...P.online];
  return { answers: fromLines(lines, n, kind === "agent" ? 1 : 0) };
}
export function mockTwin({ me }, n) { return { guesses: fromLines(person(me).online ?? [], n) }; }
