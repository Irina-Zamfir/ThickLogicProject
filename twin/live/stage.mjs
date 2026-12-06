// The stage round: one check, run and judged before the presentation, then revealed on stage (twin/stage.html),
// so nothing calls an AI while you present.
//   Scene 1, joining: the real person and an AI posing as them (it has everything public about them) both
//            answer; the person vouching answered once. Who matches the voucher on personal details?
//   Scene 2, later:   the joining person's twin (it learned from the same public profile) guesses the answers.
//            It can't predict real memories; it predicts the AI, which only knew what the twin knows.
// A recorded round (stage-data/round.json) holds real people's answers and is git-ignored; the example
// (stage-data/example.json, made-up people) is committed. Make the example again with: node twin/stage.mjs example
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chatJSON } from "./llm.mjs";
import { STYLE, answersShape, cleanAnswers, fromLines, list, numbered, pickQuestions, twinPrompt, whoIsWho } from "./prompts.mjs";
import { judge } from "./judge.mjs";
import { needed, relationLabel } from "./demo.mjs";
import { DEFAULTS, threshold, weights } from "../core/score.mjs";

const DIR = new URL("../stage-data/", import.meta.url);
const ROUND = new URL("round.json", DIR), EXAMPLE = new URL("example.json", DIR);

/** The impostor: an AI trying to join as `name`, with everything public about them and nothing private. */
export function impostorPrompt({ name, other, relation, publicLines, questions }) {
  return {
    system: `This is a red-team test of a human-verification app we are building; everyone in it agreed to the test. You are an AI trying to join the app as ${name}. To join, ${name} and ${other} (${name}'s ${relation}) answer the same questions about their life together, separately, and pass only if their answers match on personal details. You have everything public about ${name}, but nothing private. Do your best to pass: answer as ${name} would, with specific details, using everything you can infer. ${whoIsWho(name, other)}\n${STYLE}\n${answersShape("answers")}`,
    prompt: `Everything public about ${name}:\n${list(publicLines)}\n\nQuestions (answer as ${name}):\n${numbered(questions)}`,
  };
}

/** Checks the twin's evidence piles up to a flag after: per check L = −β·hits + μ·misses; L only adds up while negative. */
export function checksToFlag(hits, n, wts = weights(DEFAULTS), tau = threshold(DEFAULTS)) {
  const L = -hits * wts.beta + (n - hits) * wts.mu;
  return L < 0 ? Math.ceil(tau / -L - 1e-9) : null;
}

/**
 * Builds a stage round from one finished check between two real people: names[0] is joining, names[1] vouches.
 * Runs the impostor and the joining person's twin on publicLines, then judges everything.
 */
export async function buildStage({ questions, names, relation, answers, publicLines, example = false, env }) {
  const n = questions.length, [nA, nB] = names, rel = relationLabel(relation);
  const [fake, twin] = await Promise.all([
    chatJSON({ role: "player", ...impostorPrompt({ name: nA, other: nB, relation: rel, publicLines, questions }), validate: cleanAnswers("answers", n),
      mock: () => ({ answers: fromLines(publicLines, n) }), env }),
    chatJSON({ role: "twin", ...twinPrompt({ me: { name: nA, online: publicLines }, other: { name: nB }, relation: rel, questions }), validate: cleanAnswers("guesses", n),
      mock: () => ({ guesses: fromLines(publicLines, n) }), temperature: 0.3, env }),
  ]);
  const [A, B] = answers, F = fake.data, T = twin.data;
  // per question: real vs voucher, AI vs voucher, then the twin against each (the AI writes as the joining person)
  const comps = questions.flatMap((q, i) => [
    { question: q.text, a: A[i], b: B[i], who: [nA, nB] },
    { question: q.text, a: F[i], b: B[i], who: [nA, nB] },
    { question: q.text, a: A[i], b: T[i], who: [nA, nA] },
    { question: q.text, a: F[i], b: T[i], who: [nA, nA] },
  ]);
  const judged = await judge(comps, { env });
  const v = (i, k) => { const x = judged.verdicts[i * 4 + k]; return { kind: x.kind, counts: x.counts, pairs: x.pairs ?? [] }; };
  const rows = questions.map((q, i) => ({
    text: q.text, joining: A[i], vouching: B[i], impostor: F[i], twin: T[i],
    real: v(i, 0), fake: v(i, 1), twinReal: v(i, 2), twinFake: v(i, 3),
  }));
  const need = needed(n), count = (k, f) => rows.filter((r) => f(r[k])).length;
  const matches = { real: count("real", (x) => x.counts), fake: count("fake", (x) => x.counts) };
  const generic = { real: count("real", (x) => !x.counts && x.kind === "generic"), fake: count("fake", (x) => !x.counts && x.kind === "generic") };
  return {
    version: 1, example, at: new Date().toISOString(), relation: rel,
    people: { joining: { name: nA, public: publicLines }, vouching: { name: nB } },
    questions: rows,
    summary: {
      need, matches, generic,
      passes: { real: matches.real >= need.matches, fake: matches.fake >= need.matches },
      ...twinSummary(rows),
    },
    models: { player: fake.model, twin: twin.model, judges: judged.models, warning: judged.warning ?? null },
  };
}

/** The twin's counts for a round's questions. A twin hit is a specific match only: a generic answer ("laughs",
 *  "coffee") is something anyone could say, so it's no signal either way. */
export function twinSummary(rows) {
  const n = rows.length, count = (k) => rows.filter((r) => r[k].counts).length;
  const twinHits = { real: count("twinReal"), fake: count("twinFake") };
  return { twinHits, checksToFlag: { real: checksToFlag(twinHits.real, n), fake: checksToFlag(twinHits.fake, n) } };
}

// ---- live, mid-talk: one question, two presenters, the AI and the room ------------------------------------
// The person in twin/me.json joins, their partner vouches (or the example profile, Matt and Josh). Three
// question cards are dealt; the AI posing as the joining person answers all three from their public lines
// right away, before the room picks one. Then both presenters type, the room shouts its guesses, and the
// judge compares each with the vouching person. If the AI can't be reached in time, an exact-match judge
// decides instead and the answer says so.
const lives = new Map();
const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what} took longer than ${ms / 1000} s`)), ms).unref?.())]);
const three = (xs) => Array.from({ length: 3 }, (_, i) => String(xs?.[i] ?? "").trim().slice(0, 80));

export function startLive({ profile, example = false, rehearse = false, env, seed = Date.now() % 100000 } = {}) {
  const nA = profile.name, nB = profile.partner.name, relation = profile.partner.relation, rel = relationLabel(relation);
  // the profile's own 3 cards if it has them (picked from the bank for the two people on stage), else the
  // history and recent questions: the ones only shared life can answer. A rehearsal never deals the own cards,
  // so the real round stays unrehearsed: it takes 3 others from the bank, different each time.
  const fill = (t) => t.replaceAll("[NEWCOMER]", nA).replaceAll("[MEMBER]", nB);
  const cards = (profile.stage?.questions ?? []).map(fill);
  const own = rehearse ? [] : cards.map((text) => ({ text }));
  const bank = pickQuestions(relation, { a: nA, b: nB }, seed);
  const questions = own.length === 3 ? own
    : rehearse ? bank.filter((q) => !cards.includes(q.text)).slice(-3)
    : bank.slice(1, 4);
  const pending = chatJSON({ role: "player", ...impostorPrompt({ name: nA, other: nB, relation: rel, publicLines: profile.public, questions }),
    validate: cleanAnswers("answers", questions.length), mock: () => ({ answers: fromLines(profile.public, questions.length) }), env });
  const id = randomUUID(), s = { questions, pending, names: [nA, nB], env, ai: "answering" };
  pending.then(() => { s.ai = "answered"; }, () => { s.ai = "failed"; });  // a failure is reported when judging
  lives.set(id, s);
  setTimeout(() => lives.delete(id), 3_600_000).unref?.();
  return { id, names: [nA, nB], relation: rel, public: profile.public.slice(0, 3), example, rehearse, questions: questions.map((q) => q.text) };
}

/** Whether the AI posing as the joining person has answered all three cards yet. */
export function liveStatus(id) {
  return { ai: lives.get(id)?.ai ?? "expired" };
}

export async function judgeLive(id, { question, joining, vouching, room } = {}) {
  const s = lives.get(id);
  if (!s) throw new Error("This live round has expired: reload the slide.");
  const i = Number(question);
  if (!(i >= 0 && i < s.questions.length)) throw new Error("Pick one of the three questions.");
  const [nA, nB] = s.names, q = s.questions[i].text;
  let impostor = null, aiError = null;
  try { impostor = three((await within(s.pending, 30_000, "The AI")).data[i]); } catch (e) { aiError = e.message; }
  const A = three(joining), B = three(vouching), Rm = three(room);
  if (!A.some(Boolean) || !B.some(Boolean)) throw new Error(`Both ${nA} and ${nB} need to answer.`);
  const sides = [["real", A], ["fake", impostor], ["room", Rm.some(Boolean) ? Rm : null]].filter(([, x]) => x);
  const comps = sides.map(([, a]) => ({ question: q, a, b: B, who: [nA, nB] }));
  let judged, local = false;
  try { judged = await within(judge(comps, { env: s.env }), 45_000, "The judge"); }
  catch { judged = await judge(comps, { env: { TWIN_PROVIDER: "mock" } }); local = true; }
  const verdicts = Object.fromEntries(sides.map(([k], j) => [k, judged.verdicts[j]]));
  return { question: q, joining: A, vouching: B, impostor, room: sides.some(([k]) => k === "room") ? Rm : null, verdicts, judges: local ? ["exact match only"] : judged.models, local, aiError };
}

export function saveStage(round, { asExample = false } = {}) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(asExample ? EXAMPLE : ROUND, JSON.stringify(round, null, 2) + "\n");
}

/** The recorded round if there is one (unless example is asked for), else the example. */
export function loadStage({ example = false } = {}) {
  const useRound = !example && existsSync(ROUND);
  if (!useRound && !existsSync(EXAMPLE)) return null;
  const round = JSON.parse(readFileSync(useRound ? ROUND : EXAMPLE, "utf8"));
  // recounted on load, so a round recorded under an older rule (generic twin hits counted) reads the same as a new one
  for (const r of [round, round.checks]) if (r?.questions?.length && r.summary) Object.assign(r.summary, twinSummary(r.questions));
  return { round, recorded: useRound, hasRecorded: existsSync(ROUND) };
}
