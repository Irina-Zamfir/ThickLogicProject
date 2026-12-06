// The interactive demo: you play one of the made-up people (personas.json) in a bond check.
//   real:     you see their memories with their partner, and should pass
//   impostor: you only see their internet activity (what an attacker or an AI on their phone has), and should fail
// The partner is always the real one, played by an AI from their memories. Your twin guesses your answers
// from the same internet activity. The judge and the formula are the same as everywhere else.
import { randomUUID } from "node:crypto";
import { chatJSON } from "./llm.mjs";
import { CAST, SLOTS, cleanAnswers, memoriesOf, mockPlayer, mockTwin, pickQuestions, playerPrompt, relationFor, twinPrompt } from "./prompts.mjs";
import { judge } from "./judge.mjs";
import { DEFAULTS, caseOf, threshold, weights } from "../core/score.mjs";

const PAIRS = CAST.scenarios.filter((s) => s.real);
const rounds = new Map();

/** What the page offers: the real pairs, and who's in them. */
export function demoOptions() {
  const person = (id) => ({ id, name: CAST.people[id].name, about: CAST.people[id].about });
  return PAIRS.map((s) => ({ id: s.id, label: s.label, relation: s.relation, a: person(s.a), b: person(s.b), relA: relationFor(s.relation, "a"), relB: relationFor(s.relation, "b") }));
}

/** Starts a round; the partner and your twin answer in the background while you type. */
export function startDemo({ pair, side = "a", mode = "real", seed = Date.now() % 100000, env } = {}) {
  const sc = PAIRS.find((s) => s.id === pair);
  if (!sc) throw new Error("Unknown pair.");
  if (!["a", "b"].includes(side) || !["real", "impostor"].includes(mode)) throw new Error("Pick a side and a mode.");
  const you = side === "a" ? sc.a : sc.b, partner = side === "a" ? sc.b : sc.a;
  const questions = pickQuestions(sc.relation, { a: CAST.people[sc.a].name, b: CAST.people[sc.b].name }, seed);
  const n = questions.length;
  const partnerSide = { kind: "human", me: partner, other: you, relation: relationFor(sc.relation, side === "a" ? "b" : "a"), questions };
  const yourSide = { me: you, other: partner, relation: relationFor(sc.relation, side), questions };
  const pending = Promise.all([
    chatJSON({ role: "player", ...playerPrompt(partnerSide), validate: cleanAnswers("answers", n), mock: () => mockPlayer(partnerSide, n), env }),
    chatJSON({ role: "twin", ...twinPrompt(yourSide), validate: cleanAnswers("guesses", n), mock: () => mockTwin(yourSide, n), temperature: 0.3, env }),
  ]);
  pending.catch(() => {});
  const P = CAST.people[you];
  // what you get to see: an impostor only has what's online
  const brief = mode === "real"
    ? { title: `Your memories with ${CAST.people[partner].name}`, lines: memoriesOf(you, partner) }
    : { title: `${P.name}'s internet activity (all you have)`, lines: P.online };
  const id = randomUUID();
  rounds.set(id, { id, sc, side, mode, you, partner, questions, pending, env, started: Date.now() });
  setTimeout(() => rounds.delete(id), 3_600_000).unref?.();
  return {
    id, mode, questions,
    you: { id: you, name: P.name, about: P.about }, partner: { id: partner, name: CAST.people[partner].name, relation: relationFor(sc.relation, side) },
    brief,
  };
}

/** Your answers in: the judge compares them with your partner's and your twin's; points as in the formula. */
export async function finishDemo(id, answers) {
  const r = rounds.get(id);
  if (!r) throw Object.assign(new Error("That round expired. Start a new one."), { status: 404 });
  const n = r.questions.length;
  if (!Array.isArray(answers) || answers.length < n) throw Object.assign(new Error(`Send answers for all ${n} questions.`), { status: 400 });
  const yours = answers.slice(0, n).map((a) => {
    const xs = (Array.isArray(a) ? a : [a]).map((x) => String(x ?? "").trim().slice(0, 60)).filter(Boolean).slice(0, SLOTS);
    while (xs.length < SLOTS) xs.push("");
    return xs;
  });
  if (yours.every((a) => !a[0])) throw Object.assign(new Error("Answer at least one question."), { status: 400 });
  const [partner, twin] = await r.pending;
  const comps = r.questions.flatMap((q, i) => [
    { question: q.text, a: yours[i], b: partner.data[i] },
    { question: q.text, a: yours[i], b: twin.data[i] },
  ]);
  const judged = await judge(comps, { env: r.env });
  const wts = weights(DEFAULTS), tau = threshold(DEFAULTS);
  const rows = r.questions.map((q, i) => {
    const m = judged.verdicts[i * 2], p = judged.verdicts[i * 2 + 1];
    // matching counts only specific matches; the twin test counts any match (see check.mjs)
    const matched = m.counts, predicted = p.kind != null;
    return {
      question: q.text, yours: yours[i], partner: partner.data[i], twin: twin.data[i],
      match: { counts: matched, kind: m.kind, pair: m.pair }, twinHit: { counts: predicted, kind: p.kind, pair: p.pair },
      case: caseOf(matched, predicted),
      points: { partner: matched ? wts.alpha : wts.delta, twin: predicted ? -wts.beta : wts.mu },
    };
  });
  const S = rows.reduce((s, x) => s + x.points.partner, 0), L = rows.reduce((s, x) => s + x.points.twin, 0);
  rounds.delete(id);
  return {
    mode: r.mode, you: CAST.people[r.you].name, partner: CAST.people[r.partner].name, rows, tau,
    partnerHalf: S, twinHalf: L, matches: rows.filter((x) => x.match.counts).length, twinHits: rows.filter((x) => x.twinHit.counts).length,
    // one check on its own: proof needs S ≥ τ; the twin flags an AI at L ≤ -τ
    verdict: L <= -tau ? "ai" : S >= tau ? "human" : S > 0 ? "gaining" : "failing",
    judges: { models: judged.models, disputes: judged.disputes, warning: judged.warning },
    ms: Date.now() - r.started,
  };
}
