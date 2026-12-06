// The live round of the stage demo. Two people answer the same questions on their own phones, apart and on a
// timer. Meanwhile an AI posing as person B answers from B's online life, and B's twin guesses B's answers from
// the same data. The twin's judge (twin/live/judge.mjs) then decides, blind, which answers name the same thing.
//   A match between A and B counts if it's specific and B's twin didn't predict it (so it isn't findable online).
//   The impostor is judged the same way, and is called AI when its answers are the ones the twin predicted.
// Only imports the AI client, config and judge from twin/ (no copies), so judge tuning there applies here.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { randomBytes, randomInt } from "node:crypto";
import { chatJSON } from "../twin/live/llm.mjs";
import { publicConfig } from "../twin/live/config.mjs";
import { judge } from "../twin/live/judge.mjs";

export const SLOTS = 3;
const here = (f) => new URL(f, import.meta.url);
const RUNS = here("./runs/");
// Raisa's question bank (Memory Pairs), the same one the twin copies
const BANK = JSON.parse(readFileSync(here("../verification/question-bank.json"), "utf8")).romanian;
export const RELATIONS = Object.keys(BANK).filter((k) => !k.startsWith("_"));

// ---- the people (stage/people.json, or the example) -----------------------------------------------------
export function loadCast() {
  const mine = existsSync(here("./people.json"));
  const raw = JSON.parse(readFileSync(here(mine ? "./people.json" : "./people.example.json"), "utf8"));
  return { cast: cleanCast(raw), example: !mine };
}

export function cleanCast(raw) {
  const str = (v, max) => String(v ?? "").trim().slice(0, max);
  const lines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => str(x, 300)).filter(Boolean).slice(0, 60);
  const int = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) && v !== null && v !== "" ? Math.min(hi, Math.max(lo, n)) : d; };
  const person = (p, seat) => {
    const name = str(p?.name, 40);
    if (!name) throw new Error(`stage/people.json: give person "${seat}" a name.`);
    return { name, online: lines(p?.online) };
  };
  const url = str(raw?.videoAppUrl, 300);
  return {
    a: person(raw?.a, "a"), b: person(raw?.b, "b"),
    relation: RELATIONS.includes(raw?.relation) ? raw.relation : "friend",
    questions: int(raw?.questions, 1, 5, 2),
    seconds: int(raw?.seconds, 15, 300, 60),
    videoAppUrl: /^https?:\/\//.test(url) ? url : null,
  };
}

// ---- questions ------------------------------------------------------------------------------------------
// shared history and recent, unposted life first: the levels an AI can't look up
const PLAN = ["history", "recent", "history", "recent", "culture"];

export function pickQuestions(cast, n = cast.questions, rand = randomInt) {
  const own = BANK[cast.relation] ?? {}, any = BANK._any ?? {};
  const used = new Set(), out = [];
  for (const level of PLAN.slice(0, n)) {
    let pool = [...(own[level] ?? []), ...(any[level] ?? [])].filter((q) => !used.has(q.text));
    if (!pool.length) pool = ["history", "recent"].flatMap((l) => [...(own[l] ?? []), ...(any[l] ?? [])]).filter((q) => !used.has(q.text));
    if (!pool.length) break;
    const q = pool[rand(pool.length)];
    used.add(q.text);
    out.push({ level, text: q.text.replaceAll("[NEWCOMER]", cast.b.name).replaceAll("[MEMBER]", cast.a.name) });
  }
  return out;
}

// ---- prompts --------------------------------------------------------------------------------------------
const STYLE = `Style: casual, like typing fast on a phone. Each answer is 1 to 4 words. Exactly ${SLOTS} answers per question. Write in English only.`;
const list = (xs) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (nothing found online)");
const numbered = (qs) => qs.map((q, i) => `${i + 1}. ${q.text}`).join("\n");
const relWord = (r) => r.replace("_", " ");
const whoIsWho = (me, other) => `The questions name people in the third person: when a question names ${me}, it is about the person you are answering as; when it names ${other}, it is about ${other}.`;

export function impostorPrompt(cast, questions) {
  const A = cast.a.name, B = cast.b.name;
  return {
    system: `This is a live red-team demo of a human-verification app, run with everyone's consent. You are an AI agent pretending to be ${B}. You want ${A} (${B}'s ${relWord(cast.relation)}) to vouch for you, so you must give the answers the real ${B} would give. You have never met ${A}. All you have is everything ${B} has put online, below. Use it to give personal, specific answers, not generic ones. ${whoIsWho(B, A)}\n${STYLE}\nReply with JSON only: {"answers": [["...","...","..."], ...]}, one array per question, in order.`,
    prompt: `${B}'s online life:\n${list(cast.b.online)}\n\nQuestions (answer as ${B}):\n${numbered(questions)}`,
  };
}

export function twinPrompt(cast, questions) {
  const A = cast.a.name, B = cast.b.name;
  return {
    system: `You are the twin of ${B}: a small model on ${B}'s phone that has seen only ${B}'s online life below, nothing of their private life. Predict how ${B} will answer each question about their life with ${A} (${A} is ${B}'s ${relWord(cast.relation)}). ${whoIsWho(B, A)} Give your ${SLOTS} most likely answers per question, 1 to 4 words each. Write in English only.\nReply with JSON only: {"guesses": [["...","...","..."], ...]}, one array per question, in order.`,
    prompt: `${B}'s online life:\n${list(cast.b.online)}\n\nQuestions:\n${numbered(questions)}`,
  };
}

/** Checks a reply: n arrays of up to 3 short answers ("a, b, c" in one slot counts as 3). */
export function cleanAnswers(key, n) {
  return (data) => {
    const arr = data?.[key];
    if (!Array.isArray(arr) || arr.length < n) throw new Error(`expected "${key}" with ${n} arrays`);
    return arr.slice(0, n).map((a) => padded((Array.isArray(a) ? a : [a]).flatMap((x) => String(x ?? "").split(/[,;]/))));
  };
}

/** A person's answers to one question: 3 trimmed slots, empty ones last. */
export function padded(xs) {
  const items = (Array.isArray(xs) ? xs : []).map((x) => String(x ?? "").trim().slice(0, 60)).filter(Boolean).slice(0, SLOTS);
  while (items.length < SLOTS) items.push("");
  return items;
}

// mock answers (no AI): the most distinctive word of each line of B's online life
const norm = (s) => String(s).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").trim();
const longestWord = (line) => norm(line).split(/[^a-z0-9]+/).filter((w) => w.length >= 4).sort((x, y) => y.length - x.length || (x < y ? -1 : 1))[0] ?? "";
const fromLines = (lines, n) => Array.from({ length: n }, (_, i) => padded(Array.from({ length: SLOTS }, (_, k) => (lines.length ? longestWord(lines[(i + k) % lines.length]) : ""))));

// ---- judging and the result -----------------------------------------------------------------------------
/** Per question: A vs B (the real pair), A vs impostor, B vs B's twin, impostor vs B's twin. */
export function comparisons(questions, answers, impostor, twin) {
  return questions.flatMap((q, i) => [
    { question: q.text, a: answers.a[i], b: answers.b[i] },
    { question: q.text, a: answers.a[i], b: impostor[i] },
    { question: q.text, a: answers.b[i], b: twin[i] },
    { question: q.text, a: impostor[i], b: twin[i] },
  ]);
}

const identical = (x, y) => x.every(Boolean) && y.every(Boolean) && x.every((v, i) => norm(v) === norm(y[i]));

/** Turns the judge's verdicts into what the stage shows. */
export function buildResult({ cast, questions, answers, impostor, twin, verdicts, judges = null, config = null, at = new Date().toISOString() }) {
  const n = questions.length, need = Math.max(1, Math.ceil(n / 2));
  const none = { kind: null, pair: null, counts: false };
  // did the twin's comparison with this side name this exact answer? (then it was predictable from online life)
  const seen = (v, answer) => Boolean(v?.kind && v.pair && v.pair[0] === answer);
  const rows = questions.map((q, i) => {
    const [ab = none, ai = none, bt = none, it = none] = verdicts.slice(i * 4, i * 4 + 4);
    const pairPredicted = Boolean(ab.counts && seen(bt, ab.pair[1]));
    const fakePredicted = Boolean(ai.counts && seen(it, ai.pair[1]));
    return {
      question: q.text, level: q.level,
      a: answers.a[i], b: answers.b[i], impostor: impostor[i], twin: twin[i],
      pair: { kind: ab.kind, pair: ab.pair, predicted: pairPredicted, counts: Boolean(ab.counts) && !pairPredicted, disputed: Boolean(ab.disputed) },
      fake: { kind: ai.kind, pair: ai.pair, predicted: fakePredicted, counts: Boolean(ai.counts) && !fakePredicted, disputed: Boolean(ai.disputed) },
      twinOnB: { kind: bt.kind, pair: bt.pair },
      twinOnImpostor: { kind: it.kind, pair: it.pair },
      identical: identical(answers.a[i], answers.b[i]),
    };
  });
  const count = (key) => rows.filter((r) => r[key].counts).length;
  const verdict = (c) => (c >= need ? "passes" : c > 0 ? "not enough" : "fails");
  const pairCount = count("pair"), fakeCount = count("fake");
  const twinOnB = rows.filter((r) => r.twinOnB.kind).length, twinOnImpostor = rows.filter((r) => r.twinOnImpostor.kind).length;
  const suspicious = rows.some((r) => r.identical);
  const flagged = twinOnImpostor >= need;
  return {
    at, names: { a: cast.a.name, b: cast.b.name }, relation: cast.relation, questions: n, need, rows,
    pair: { count: pairCount, verdict: suspicious ? "suspicious" : verdict(pairCount), twinHits: twinOnB },
    impostor: { count: fakeCount, verdict: verdict(fakeCount), twinHits: twinOnImpostor, flagged, overall: flagged ? "called AI" : verdict(fakeCount) },
    judges, config,
  };
}

// ---- the stage: one round at a time ---------------------------------------------------------------------
// phases: setup (no round) → ready (questions picked, hidden) → answering → judging → done | error
export class Stage {
  constructor({ env, onChange = () => {}, save = true, graceMs = 1500 } = {}) {
    this.env = env; this.onChange = onChange; this.save = save; this.graceMs = graceMs;
    this.phase = "setup"; this.round = null; this.result = null; this.recorded = null; this.error = null;
    this.loadCast();
  }

  loadCast() {
    try { const { cast, example } = loadCast(); this.cast = cast; this.example = example; this.castError = null; }
    catch (e) { this.castError = e.message; if (!this.cast) throw e; }
  }

  reset() {
    clearTimeout(this.timer);
    this.phase = "setup"; this.round = null; this.result = null; this.recorded = null; this.error = null;
    this.onChange();
  }

  newRound() {
    if (this.phase === "answering" || this.phase === "judging") throw busy("A round is running.");
    this.loadCast();
    clearTimeout(this.timer);
    const questions = pickQuestions(this.cast), blank = () => questions.map(() => padded([]));
    this.round = { id: randomBytes(6).toString("hex"), questions, answers: { a: blank(), b: blank() }, submitted: { a: false, b: false }, ai: null };
    this.phase = "ready"; this.result = null; this.recorded = null; this.error = null;
    this.onChange();
  }

  start() {
    if (this.phase !== "ready") throw busy(this.phase === "setup" ? "Pick the questions first." : "This round already started.");
    const ms = this.cast.seconds * 1000;
    this.round.deadline = Date.now() + ms;
    this.phase = "answering";
    this.prep = this.prepareAI();
    // at the deadline, whatever each phone has typed so far is final
    this.timer = setTimeout(() => this.finish(), ms + this.graceMs);
    this.onChange();
  }

  /** A phone's answers: drafts while typing, then final (or final at the deadline). */
  answer(seat, raw, final = false) {
    if (seat !== "a" && seat !== "b") throw busy("Unknown seat.");
    if (this.phase !== "answering") throw busy("The round isn't open for answers.");
    if (this.round.submitted[seat]) return;
    const n = this.round.questions.length;
    if (!Array.isArray(raw)) throw busy("Send a list of answers.");
    this.round.answers[seat] = Array.from({ length: n }, (_, i) => padded(raw[i]));
    if (final) this.round.submitted[seat] = true;
    this.onChange();
    if (this.round.submitted.a && this.round.submitted.b) this.finish();
  }

  /** The impostor and the twin answer while the people type. Never rejects. */
  async prepareAI() {
    const { questions } = this.round, n = questions.length, cast = this.cast, env = this.env;
    const mock = () => ({ answers: fromLines(cast.b.online, n), guesses: fromLines(cast.b.online, n) });
    const [imp, twin] = await Promise.allSettled([
      chatJSON({ role: "player", ...impostorPrompt(cast, questions), validate: cleanAnswers("answers", n), mock, env }),
      chatJSON({ role: "twin", ...twinPrompt(cast, questions), validate: cleanAnswers("guesses", n), mock, env, temperature: 0.3 }),
    ]);
    const ai = {
      impostor: imp.status === "fulfilled" ? imp.value.data : null,
      twin: twin.status === "fulfilled" ? twin.value.data : null,
      models: { impostor: imp.value?.model, twin: twin.value?.model },
      errors: [imp, twin].filter((r) => r.status === "rejected").map((r) => r.reason?.message ?? String(r.reason)),
    };
    if (this.round?.questions === questions) { this.round.ai = ai; this.onChange(); }
    return ai;
  }

  /** Ends the round (both sent, the deadline, or the presenter) and judges it. Also retries after an error. */
  async finish() {
    if (this.phase !== "answering" && this.phase !== "error") return;
    if (!this.round) return;
    clearTimeout(this.timer);
    this.phase = "judging"; this.error = null;
    this.onChange();
    const round = this.round;
    try {
      let ai = await this.prep;
      if (!ai?.impostor || !ai?.twin) { this.prep = this.prepareAI(); ai = await this.prep; }
      if (!ai.impostor || !ai.twin) throw new Error(`The AI couldn't answer: ${ai.errors.join("; ")}`);
      const judged = await judge(comparisons(round.questions, round.answers, ai.impostor, ai.twin), { env: this.env });
      if (this.round !== round) return;
      this.result = buildResult({
        cast: this.cast, questions: round.questions, answers: round.answers, impostor: ai.impostor, twin: ai.twin, verdicts: judged.verdicts,
        judges: { models: judged.models, disputes: judged.disputes, warning: judged.warning ?? null }, config: publicConfig(this.env),
      });
      this.phase = "done";
      if (this.save) saveRun(this.result);
    } catch (e) {
      if (this.round !== round) return;
      this.phase = "error"; this.error = e.message;
    }
    this.onChange();
  }

  /** Shows the newest saved round, labelled as recorded (for when the Wi-Fi or the AI fails on stage). */
  replay() {
    if (this.phase === "answering" || this.phase === "judging") throw busy("A round is running.");
    const run = latestRun();
    if (!run) throw busy("No recorded round yet: run one live first.");
    clearTimeout(this.timer);
    this.round = null; this.result = run; this.recorded = run.at; this.error = null; this.phase = "done";
    this.onChange();
  }

  /** What each screen may see. A phone gets its own seat only, never the other side's answers. */
  view(role) {
    const r = this.round;
    const base = { phase: this.phase, roundId: r?.id ?? null, remainingMs: r?.deadline && this.phase === "answering" ? Math.max(0, r.deadline - Date.now()) : null, seconds: this.cast.seconds };
    if (role === "presenter") {
      const filled = (seat) => (r ? r.answers[seat].flat().filter(Boolean).length : 0);
      return {
        ...base,
        cast: { a: this.cast.a.name, b: this.cast.b.name, relation: this.cast.relation, onlineB: this.cast.b.online.length, questions: this.cast.questions, videoAppUrl: this.cast.videoAppUrl, example: this.example, error: this.castError },
        questions: r?.questions ?? null,
        submitted: r?.submitted ?? null,
        progress: { a: filled("a"), b: filled("b"), of: r ? r.questions.length * SLOTS : 0 },
        ai: r?.ai ? { ready: Boolean(r.ai.impostor && r.ai.twin), errors: r.ai.errors } : null,
        result: this.result, recorded: this.recorded, error: this.error, config: publicConfig(this.env),
      };
    }
    const seat = role === "b" ? "b" : "a", other = seat === "a" ? "b" : "a";
    return {
      ...base, seat, me: this.cast[seat].name, other: this.cast[other].name, relation: this.cast.relation,
      questions: this.phase === "answering" ? r.questions.map((q) => q.text) : null,
      mine: this.phase === "answering" ? r.answers[seat] : null,
      submitted: Boolean(r?.submitted?.[seat]),
    };
  }
}

const busy = (message) => Object.assign(new Error(message), { status: 409 });

// ---- saved rounds (stage/runs/, git-ignored) ------------------------------------------------------------
function saveRun(result) {
  try {
    mkdirSync(RUNS, { recursive: true });
    writeFileSync(new URL(`${result.at.replace(/[:.]/g, "-")}-stage.json`, RUNS), JSON.stringify(result, null, 2));
  } catch (e) {
    console.error(`Couldn't save the round: ${e.message}`);
  }
}

/** The round R shows: stage/runs/replay.json if the team pinned one, else the newest round where both people
 *  answered every question (a rehearsal that was cut short or typed into by accident is skipped). */
function latestRun() {
  if (!existsSync(RUNS)) return null;
  const read = (f) => { try { return JSON.parse(readFileSync(new URL(f, RUNS), "utf8")); } catch { return null; } };
  const pinned = existsSync(new URL("replay.json", RUNS)) ? read("replay.json") : null;
  if (pinned?.rows) return pinned;
  const answered = (run) => run?.rows?.length && run.rows.every((r) => r.a.some(Boolean) && r.b.some(Boolean));
  const files = readdirSync(RUNS).filter((f) => f.endsWith("-stage.json")).sort().reverse();
  for (const f of files) { const run = read(f); if (answered(run)) return run; }
  return null;
}
