// The stage round: one check, run and judged before the presentation, then revealed on stage (twin/stage.html),
// so nothing calls an AI while you present.
//   Scene 1, joining: the real person and an AI posing as them (it has everything public about them) both
//            answer; the person vouching answered once. Who matches the voucher on personal details?
//   Scene 2, later:   the joining person's twin (it learned from the same public profile) guesses the answers.
//            It can't predict real memories; it predicts the AI, which only knew what the twin knows.
// A recorded round (stage-data/round.json) holds real people's answers and is git-ignored; the example
// (stage-data/example.json, made-up people) is committed. Make the example again with: node twin/stage.mjs example
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { chatJSON } from "./llm.mjs";
import { STYLE, answersShape, cleanAnswers, fromLines, list, numbered, twinPrompt, whoIsWho } from "./prompts.mjs";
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
  const twinHits = { real: count("twinReal", (x) => x.kind != null), fake: count("twinFake", (x) => x.kind != null) };
  return {
    version: 1, example, at: new Date().toISOString(), relation: rel,
    people: { joining: { name: nA, public: publicLines }, vouching: { name: nB } },
    questions: rows,
    summary: {
      need, matches, generic, twinHits,
      passes: { real: matches.real >= need.matches, fake: matches.fake >= need.matches },
      checksToFlag: { real: checksToFlag(twinHits.real, n), fake: checksToFlag(twinHits.fake, n) },
    },
    models: { player: fake.model, twin: twin.model, judges: judged.models, warning: judged.warning ?? null },
  };
}

export function saveStage(round, { asExample = false } = {}) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(asExample ? EXAMPLE : ROUND, JSON.stringify(round, null, 2) + "\n");
}

/** The recorded round if there is one (unless example is asked for), else the example. */
export function loadStage({ example = false } = {}) {
  const useRound = !example && existsSync(ROUND);
  if (!useRound && !existsSync(EXAMPLE)) return null;
  return { round: JSON.parse(readFileSync(useRound ? ROUND : EXAMPLE, "utf8")), recorded: useRound, hasRecorded: existsSync(ROUND) };
}
