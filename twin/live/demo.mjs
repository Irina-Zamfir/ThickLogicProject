// The interactive demo (twin/demo.html), two ways to play:
//   cast:  you play one of the made-up people (personas.json), against their partner played by an AI
//            real:     you see their memories with their partner, and should pass
//            impostor: you only see their internet activity (what an attacker or an AI on their phone has), and should fail
//          your twin guesses your answers from the same internet activity
//   pair:  two real people on one device, taking turns; each one's twin sees only what was typed in as
//          their online life (or nothing, and then guesses what's typical)
// Either way, the check is one of two kinds:
//   first:  someone is joining. Their phone has no history yet, so they have no twin; only the match with
//           the person vouching for them counts (that person is already on the app, so their twin exists)
//   random: a later check at a random time; everyone involved has a twin
// The judge and the formula are the same as everywhere else; both return the same result shape.
import { randomUUID } from "node:crypto";
import { chatJSON } from "./llm.mjs";
import { CAST, SLOTS, cleanAnswers, mockPlayer, mockTwin, pickQuestions, playerPrompt, relationFor, twinPrompt } from "./prompts.mjs";
import { judge } from "./judge.mjs";
import { RELATIONS } from "./duel.mjs";
import { DEFAULTS, threshold, weights } from "../core/score.mjs";

const PAIRS = CAST.scenarios.filter((s) => s.real);
const CHECKS = ["first", "random"];
const rounds = new Map(); // id -> round, kept in memory for an hour
const finished = new Map(); // id -> a finished two-person round, for saving it for the stage
/** A finished two-person round: { questions, names, relation, check, answers: [A, B] }, or undefined. */
export const finishedPair = (id) => finished.get(id);
export { label as relationLabel };
const fail = (status, message) => Object.assign(new Error(message), { status });

// how the second person relates to the first, as the first sees it, and the other way round
const LABEL = { aunt_uncle: "aunt or uncle" };
const INVERSE = { mother: "child", father: "child", child: "parent", grandparent: "grandchild", aunt_uncle: "niece or nephew", teacher: "student" };
const label = (r) => LABEL[r] ?? r;
const inverse = (r) => INVERSE[r] ?? label(r);

/** With n questions: matches needed to prove a bond in one check, and twin hits that flag an AI. */
export function needed(n) {
  const w = weights(DEFAULTS), tau = threshold(DEFAULTS);
  const first = (ok) => { for (let k = 0; k <= n; k++) if (ok(k)) return k; return null; };
  return { matches: first((k) => k * w.alpha + (n - k) * w.delta >= tau), twinHits: first((k) => -k * w.beta + (n - k) * w.mu <= -tau) };
}

/** What the page offers: the made-up pairs, and the relations for real people. */
export function demoOptions() {
  const person = (id) => ({ id, name: CAST.people[id].name, about: CAST.people[id].about });
  return {
    pairs: PAIRS.map((s) => ({ id: s.id, label: s.label, relation: s.relation, a: person(s.a), b: person(s.b), relA: relationFor(s.relation, "a"), relB: relationFor(s.relation, "b") })),
    relations: RELATIONS.map((id) => ({ id, label: label(id) })),
    need: needed(5),
  };
}

function keep(round) {
  rounds.set(round.id, round);
  setTimeout(() => rounds.delete(round.id), 3_600_000).unref?.();
  return round;
}

// ---- cast: play a made-up person ------------------------------------------------------------------------
/** Starts a round; the partner and your twin answer in the background while you type. */
export function startDemo({ pair, side = "a", mode = "real", check = "random", seed = Date.now() % 100000, env } = {}) {
  const sc = PAIRS.find((s) => s.id === pair);
  if (!sc) throw fail(400, "Unknown pair.");
  if (!["a", "b"].includes(side) || !["real", "impostor"].includes(mode)) throw fail(400, "Pick a side and a mode.");
  if (!CHECKS.includes(check)) throw fail(400, "Pick a first check or a random check.");
  const you = side === "a" ? sc.a : sc.b, partner = side === "a" ? sc.b : sc.a;
  const questions = pickQuestions(sc.relation, { a: CAST.people[sc.a].name, b: CAST.people[sc.b].name }, seed);
  const n = questions.length;
  const partnerSide = { kind: "human", me: partner, other: you, relation: relationFor(sc.relation, side === "a" ? "b" : "a"), questions };
  const yourSide = { me: you, other: partner, relation: relationFor(sc.relation, side), questions };
  // in a first check you're the one joining: no history on your phone yet, so no twin
  const pending = Promise.all([
    chatJSON({ role: "player", ...playerPrompt(partnerSide), validate: cleanAnswers("answers", n), mock: () => mockPlayer(partnerSide, n), env }),
    check === "first" ? null : chatJSON({ role: "twin", ...twinPrompt(yourSide), validate: cleanAnswers("guesses", n), mock: () => mockTwin(yourSide, n), temperature: 0.3, env }),
  ]);
  pending.catch(() => {}); // errors are reported when you finish
  const P = CAST.people[you], O = CAST.people[partner];
  // what you get to see: an impostor only has what's online
  const shared = CAST.shared?.[`${you}|${partner}`] ?? CAST.shared?.[`${partner}|${you}`] ?? [];
  const own = P.with?.[partner] ?? [];
  const groups = mode === "real"
    ? [{ title: `What you and ${O.name.split(" ")[0]} both remember`, lines: shared }, { title: "In your own words", lines: own }].filter((g) => g.lines.length)
    : [{ title: `${P.name}'s internet activity`, lines: P.online }];
  const brief = { title: mode === "real" ? `Your memories with ${O.name}` : `${P.name}'s internet activity (all you have)`, lines: groups.flatMap((g) => g.lines), groups };
  const { id } = keep({ id: randomUUID(), kind: "cast", mode, check, you, partner, questions, pending, env, started: Date.now() });
  return {
    id, mode, check, twin: check !== "first", questions, need: needed(n), brief,
    you: { id: you, name: P.name, about: P.about }, partner: { id: partner, name: O.name, relation: relationFor(sc.relation, side) },
  };
}

/** Your answers in: the judge compares them with your partner's and your twin's. */
export async function finishDemo(id, answers) {
  const r = rounds.get(id);
  if (!r || r.kind !== "cast") throw fail(404, "That round expired. Start a new one.");
  const n = r.questions.length, yours = cleanSide(answers, n, "you");
  const [partner, twin] = await r.pending;
  const me = CAST.people[r.you].name, them = CAST.people[r.partner].name;
  const verdicts = await judgeRounds(r.questions, (i) => [[yours[i], partner.data[i], [me, them]], ...(twin ? [[yours[i], twin.data[i], [me, me]]] : [])], r.env);
  rounds.delete(id);
  const result = score({ questions: r.questions, answers: [yours, partner.data], twins: [twin?.data ?? null, null], verdicts: verdicts.rows });
  return {
    kind: "cast", mode: r.mode, check: r.check, you: CAST.people[r.you].name, partner: CAST.people[r.partner].name,
    people: [{ name: CAST.people[r.you].name, you: true }, { name: CAST.people[r.partner].name, ai: true }],
    ...result, judges: verdicts.judges, ms: Date.now() - r.started,
  };
}

// ---- pair: two real people on one device ----------------------------------------------------------------
const str = (v, max) => String(v ?? "").trim().slice(0, max);
const lines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => str(x, 200)).filter(Boolean).slice(0, 30);

/**
 * Picks questions for two real people; their twins start guessing in the background.
 * check "first": the first person is joining and has no twin yet; the second vouches for them.
 */
export function startPair({ names = [], relation = "friend", online = [], check = "random", seed = Date.now() % 100000, env } = {}) {
  const [a, b] = [0, 1].map((i) => ({ name: str(names[i], 40), online: lines(online[i]) }));
  if (!a.name || !b.name) throw fail(400, "Write both names.");
  if (a.name.toLowerCase() === b.name.toLowerCase()) throw fail(400, "Use two different names: the questions name each of you.");
  if (!RELATIONS.includes(relation)) throw fail(400, "Pick how you know each other.");
  if (!CHECKS.includes(check)) throw fail(400, "Pick a first check or a random check.");
  // relation is what b is to a (the question bank's convention: [MEMBER] is [NEWCOMER]'s relation, and a is the newcomer)
  const questions = pickQuestions(relation, { a: a.name, b: b.name }, seed), n = questions.length;
  const rel = [label(relation), inverse(relation)];
  const sides = [{ me: a, other: b, relation: rel[0], questions }, { me: b, other: a, relation: rel[1], questions }];
  const hasTwin = [check !== "first", true];
  const pending = Promise.all(sides.map((s, i) => (hasTwin[i] ? chatJSON({ role: "twin", ...twinPrompt(s), validate: cleanAnswers("guesses", n), mock: () => mockTwin(s, n), temperature: 0.3, env }) : null)));
  pending.catch(() => {});
  const { id } = keep({ id: randomUUID(), kind: "pair", check, people: [a, b], relation, questions, pending, env, started: Date.now() });
  return {
    id, check, questions, need: needed(n),
    people: [a, b].map((p, i) => ({ name: p.name, relation: rel[i], online: p.online.length, twin: hasTwin[i] })),
  };
}

/** Both people's answers in: the judge compares them with each other, and each with their own twin. */
export async function finishPair(id, answers) {
  const r = rounds.get(id);
  if (!r || r.kind !== "pair") throw fail(404, "That round expired. Start a new one.");
  const n = r.questions.length;
  if (!Array.isArray(answers) || answers.length !== 2) throw fail(400, "Send both people's answers.");
  const [A, B] = answers.map((x, i) => cleanSide(x, n, r.people[i].name));
  const [tA, tB] = await r.pending;
  const [nA, nB] = r.people.map((p) => p.name);
  const verdicts = await judgeRounds(r.questions, (i) => [
    [A[i], B[i], [nA, nB]],
    ...(tA ? [[A[i], tA.data[i], [nA, nA]]] : []),
    ...(tB ? [[B[i], tB.data[i], [nB, nB]]] : []),
  ], r.env);
  rounds.delete(id);
  // kept for an hour, so the round can be saved for the stage (stage.mjs)
  finished.set(id, { questions: r.questions, names: [nA, nB], relation: r.relation, check: r.check, answers: [A, B], env: r.env });
  setTimeout(() => finished.delete(id), 3_600_000).unref?.();
  const result = score({ questions: r.questions, answers: [A, B], twins: [tA?.data ?? null, tB?.data ?? null], verdicts: verdicts.rows });
  return {
    kind: "pair", check: r.check, relation: label(r.relation), people: r.people.map((p, i) => ({ name: p.name, online: p.online.length, twin: Boolean([tA, tB][i]) })),
    ...result, judges: verdicts.judges, ms: Date.now() - r.started,
  };
}

// ---- shared ---------------------------------------------------------------------------------------------
/** Up to 3 answers per question, padded; at least one answer somewhere. */
function cleanSide(answers, n, who) {
  if (!Array.isArray(answers) || answers.length < n) throw fail(400, `Send answers for all ${n} questions.`);
  const out = answers.slice(0, n).map((a) => {
    const xs = (Array.isArray(a) ? a : [a]).map((x) => str(x, 60)).filter(Boolean).slice(0, SLOTS);
    while (xs.length < SLOTS) xs.push("");
    return xs;
  });
  if (out.every((a) => !a[0])) throw fail(400, who === "you" ? "Answer at least one question." : `${who} didn't answer anything.`);
  return out;
}

/** compare(i) gives the [a, b, who] to compare for question i (who = their writers); returns the verdicts per question. */
async function judgeRounds(questions, compare, env) {
  const per = questions.map((q, i) => compare(i));
  const k = per[0].length;
  const judged = await judge(per.flatMap((cs, i) => cs.map(([a, b, who]) => ({ question: questions[i].text, a, b, who }))), { env });
  return {
    rows: questions.map((_, i) => judged.verdicts.slice(i * k, i * k + k)),
    judges: { models: judged.models, disputes: judged.disputes, warning: judged.warning },
  };
}

/**
 * The formula for one check. verdicts[i] = [match between the two people, then each twin's verdict].
 * Matching counts only specific matches; the twin test counts any match (see check.mjs).
 */
function score({ questions, answers, twins, verdicts }) {
  const w = weights(DEFAULTS), tau = threshold(DEFAULTS), n = questions.length;
  const twinAt = twins.map((t, j) => (t ? 1 + twins.slice(0, j).filter(Boolean).length : null)); // which verdict is twin j's
  const rows = questions.map((q, i) => {
    const m = verdicts[i][0];
    const hit = (v) => ({ counts: v.kind != null, kind: v.kind, pair: v.pair, pairs: v.pairs ?? [] });
    const hits = twinAt.map((at) => (at == null ? null : hit(verdicts[i][at])));
    return {
      question: q.text, answers: answers.map((a) => a[i]), twins: twins.map((t) => (t ? t[i] : null)),
      match: { counts: m.counts, kind: m.kind, pair: m.pair, pairs: m.pairs ?? [] }, twinHits: hits,
      points: { partner: m.counts ? w.alpha : w.delta, twins: hits.map((h) => (h ? (h.counts ? -w.beta : w.mu) : null)) },
    };
  });
  const partnerHalf = rows.reduce((s, x) => s + x.points.partner, 0);
  const twinHalves = twins.map((t, j) => (t ? rows.reduce((s, x) => s + x.points.twins[j], 0) : null));
  // one check on its own: proof needs S ≥ τ; a twin flags an AI at L ≤ -τ
  const flagged = twinHalves.flatMap((L, j) => (L != null && L <= -tau ? [j] : []));
  return {
    rows, tau, need: needed(n), weights: w,
    partnerHalf, twinHalves, twinHalf: twinHalves[0],
    matches: rows.filter((x) => x.match.counts).length,
    twinHits: twins.map((t, j) => (t ? rows.filter((x) => x.twinHits[j].counts).length : null)),
    flagged,
    verdict: flagged.length ? "ai" : partnerHalf >= tau ? "human" : partnerHalf > 0 ? "gaining" : "failing",
  };
}
