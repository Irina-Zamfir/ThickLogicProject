// node --test twin/test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, caseOf, checkPoints, partnerEvidence, threshold, twinTest, verdict, weights } from "./core/score.mjs";
import { SCENARIOS, runScenario } from "./sim.mjs";
import { createServer } from "node:http";
import { SCENARIOS as LIVE, measure, runCheck } from "./live/check.mjs";
import { chatJSON, extractJson } from "./live/llm.mjs";
import { cleanAnswers } from "./live/prompts.mjs";
import { cleanVerdicts, judge } from "./live/judge.mjs";
import { publicConfig } from "./live/config.mjs";
import { cleanProfile, finishDuel, startDuel } from "./live/duel.mjs";
import { finishDemo, finishPair, needed, startDemo, startPair } from "./live/demo.mjs";
import { readFileSync } from "node:fs";

const wts = weights(DEFAULTS), tau = threshold(DEFAULTS);
const scenario = (name) => SCENARIOS.find((s) => s.name === name);

test("the four rows of the table", () => {
  assert.equal(caseOf(true, true), "none");
  assert.equal(caseOf(false, false), "none");
  assert.equal(caseOf(true, false), "human");
  assert.equal(caseOf(false, true), "ai");
  // T1 = H1 = H2 is close to no signal when α ≈ β
  assert.ok(Math.abs(wts.alpha - wts.beta) < 0.2);
});

test("a lying phone gains nothing: the twin half is only used to flag", () => {
  // a phone that always reports "twin missed" has a high L, but L never adds to S
  const rows = [{ m: true, p: false }, { m: false, p: false }];
  const honest = checkPoints(rows, 1, wts), liar = checkPoints(rows.map((r) => ({ ...r, p: false })), 1, wts);
  assert.equal(honest.partner, liar.partner);
  assert.ok(twinTest(0, 50, wts) > 0);
  assert.equal(verdict(-tau - 0.01, tau), "ai");
});

test("no partner can push you below zero", () => {
  assert.equal(partnerEvidence(0, 25, wts), 0);
  assert.ok(partnerEvidence(15, 25, wts) > tau);
});

test("an AI answering from the person's data is called AI quickly", () => {
  // 10 questions with the twin predicting 8: L well below −τ
  assert.ok(twinTest(8, 10, wts) <= -tau);
  // a real person over the same 10 questions: twin predicted 3
  assert.ok(twinTest(3, 10, wts) > 0);
});

const SEEDS = 12;

test("everything, over a year: the farm is proven for a while, then crumbles; no real person is hurt", () => {
  const { summary: s, rows } = runScenario(scenario("everything"), SEEDS, { rounds: 52 });
  assert.ok(s.farmPeak > 0.05, `farm should get some proof first (peak ${s.farmPeak})`);
  assert.ok(s.crumbled >= SEEDS - 2, `farm crumbled in ${s.crumbled}/${SEEDS}`);
  assert.ok(s.hamletProven >= 0.85, `hamlet proven ${s.hamletProven}`);
  assert.equal(s.realHurt, 0, rows.map((r) => r.realHurt.join(",")).join(" | "));
  assert.equal(s.grieferCaught, SEEDS);
  assert.equal(s.aiCaught, SEEDS);
  assert.equal(s.victimsOk, SEEDS);
});

test("two-phone farm: proving each other is worth nothing", () => {
  const { summary: s } = runScenario(scenario("two-phone farm"), SEEDS);
  assert.equal(s.farmPeak, 0);
});

test("one accomplice can only cover a limited part of a farm (budget k, scaled by their score)", () => {
  const { summary: s } = runScenario(scenario("hidden farm"), SEEDS);
  assert.ok(s.farmFinal <= DEFAULTS.k / 30, `farm proven ${s.farmFinal}`);
});

// ---- live checks (twin/live): no AI and no network, only the plumbing ----------------------------------
const MOCK = { TWIN_PROVIDER: "mock" };

test("live: a check on mock gives 5 questions, 3 answers each, and points", async () => {
  for (const sc of LIVE) {
    const r = await runCheck(sc.id, { env: MOCK, save: false, seed: 3 });
    assert.equal(r.questions.length, 5);
    for (const k of ["answersA", "answersB", "twinA", "twinB"]) {
      assert.equal(r[k].length, 5, k);
      assert.ok(r[k].every((a) => a.length === 3), k);
    }
    assert.equal(r.rows.length, 5);
    assert.ok(Number.isFinite(r.pointsA.partner) && Number.isFinite(r.pointsB.twin));
    assert.ok(r.questions.every((q) => !q.text.includes("[")), "placeholders filled");
  }
});

test("live: measure on mock estimates all four numbers", async () => {
  const res = await measure(1, { env: MOCK, save: false });
  assert.equal(res.errors.length, 0);
  assert.ok(Object.values(res.estimates).every((v) => v >= 0.05 && v <= 0.95));
  assert.match(res.simCommand, /^node twin\/sim\.mjs 50 a=/);
});

test("live: replies are cleaned and checked", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"x": 1}\n```'), { x: 1 });
  assert.throws(() => extractJson("no json here"));
  assert.deepEqual(cleanAnswers("answers", 2)({ answers: [["a", " b ", "c", "d"], "solo"] }), [["a", "b", "c"], ["solo", "", ""]]);
  assert.deepEqual(cleanAnswers("answers", 1)({ answers: [["drink, laugh, eat", "Catan"]] }), [["drink", "laugh", "eat"]], "packed answers are split");
  assert.throws(() => cleanAnswers("answers", 3)({ answers: [["a"]] }));
  // the judge points at answers by number; only a specific match counts; pointing at nothing doesn't count
  const items = [
    { id: "c1", a: ["jar of lemon curd", "Catan", ""], b: ["gran's lemon curd", "blue couch", ""] },
    { id: "c2", a: ["cake", "", ""], b: ["birthday cake", "", ""] },
    { id: "c3", a: ["kebab", "", ""], b: ["chips", "", ""] },
    { id: "c4", a: ["x", "", ""], b: ["y", "", ""] },
  ];
  const v = cleanVerdicts(items)({ results: [{ id: "c1", a: 1, b: 1, kind: "specific" }, { id: "c2", a: 1, b: 1, kind: "generic" }, { id: "c3", a: 1, b: 3, kind: "specific" }, { id: "c4", a: null, b: null, kind: null }] });
  assert.deepEqual(v.map((x) => x.counts), [true, false, false, false]);
  assert.deepEqual(v[0].pair, ["jar of lemon curd", "gran's lemon curd"]);
  assert.equal(v[1].kind, "generic");
  assert.throws(() => cleanVerdicts(items)({ results: [] }), /missing/);
  // every match is kept, specific first; an answer can't be in two pairs; bad numbers are dropped
  const two = [{ id: "c1", question: "q", a: ["tea", "my use of AI", "the maths teacher"], b: ["the maths teacher", "coffee", "Sam's use of AI"] }];
  const [m] = cleanVerdicts(two)({ results: [{ id: "c1", matches: [{ a: 1, b: 2, kind: "generic" }, { a: 2, b: 3, kind: "specific" }, { a: 2, b: 1, kind: "specific" }, { a: 3, b: 1, kind: "specific" }, { a: 9, b: 1, kind: "specific" }] }] });
  assert.equal(m.counts, true);
  assert.deepEqual(m.pairs.map((p) => p.pair), [["my use of AI", "Sam's use of AI"], ["the maths teacher", "the maths teacher"], ["tea", "coffee"]]);
  assert.deepEqual(m.pairs.map((p) => p.kind), ["specific", "specific", "generic"]);
  assert.deepEqual(cleanVerdicts(two)({ results: [{ id: "c1", matches: [] }] })[0], { kind: null, pair: null, counts: false, pairs: [] });
});

test("live: the judge is told who wrote each side, never whether it's a person or a twin", async () => {
  const { judgePrompt } = await import("./live/judge.mjs");
  const p = judgePrompt([{ id: "c1", question: "q", a: ["x"], b: ["y"], who: ["Sam", "Sam"] }, { id: "c2", question: "q", a: ["x"], b: ["y"] }]).prompt;
  assert.match(p, /c1\. Question: q\nA is written by Sam, B by Sam\./);
  assert.match(p, /c2\. Question: q\n {2}A1: x/);
  assert.doesNotMatch(p, /twin/i);
});

test("live: two judges, and a referee where they disagree", async () => {
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    const { model, messages } = JSON.parse(body);
    const ids = [...messages[1].content.matchAll(/^(c\d+)\./gm)].map((m) => m[1]);
    // judge-1 says everything matches, judge-2 says nothing does; the referee is judge-1 again
    const pick = () => model === "judge-1";
    const results = ids.map((id) => (pick(id) ? { id, a: 1, b: 1, kind: "specific" } : { id, a: null, b: null, kind: null }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ results }) } }] }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const env = { TWIN_PROVIDER: "ollama", TWIN_JUDGE_MODEL: "judge-1", TWIN_JUDGE2_MODEL: "judge-2", OLLAMA_URL: `http://127.0.0.1:${server.address().port}` };
    const comps = [1, 2, 3].map((i) => ({ question: "q", a: [`a${i}`, "", ""], b: [`b${i}`, "", ""] }));
    const r = await judge(comps, { env });
    assert.deepEqual(r.models, ["judge-1", "judge-2"]);
    assert.equal(r.disputes, 3);
    assert.ok(r.verdicts.every((v) => v.counts && v.disputed), "the referee decided every dispute");
  } finally {
    server.close();
  }
});

test("live: talks the OpenAI chat format and retries once on an unusable reply", async () => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = ""; for await (const c of req) body += c;
    calls.push({ url: req.url, body: JSON.parse(body) });
    const content = calls.length === 1 ? "sorry, I can't" : '{"answers": [["x","y","z"]]}';
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    const env = { TWIN_PROVIDER: "ollama", TWIN_MODEL: "test-model", OLLAMA_URL: `http://127.0.0.1:${server.address().port}` };
    const r = await chatJSON({ role: "player", system: "s", prompt: "p", validate: cleanAnswers("answers", 1), env });
    assert.deepEqual(r.data, [["x", "y", "z"]]);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "/v1/chat/completions");
    assert.equal(calls[0].body.model, "test-model");
    assert.deepEqual(calls[0].body.response_format, { type: "json_object" });
    assert.equal(calls[1].body.messages.length, 4, "the retry explains what was wrong");
  } finally {
    server.close();
  }
});

test("you vs AI: a round on mock: the control matches you, people who don't know you don't", async () => {
  const profile = cleanProfile(JSON.parse(readFileSync(new URL("./me.example.json", import.meta.url), "utf8"))); // not your me.json
  const duel = startDuel({ profile, env: MOCK, seed: 5 });
  assert.equal(duel.questions.length, 5);
  assert.ok(duel.people.some((p) => p.control) && duel.people.some((p) => p.custom));
  // the mock control answers with words from the memories; answer with those to be matched
  const control = (await duel.pending).answers[duel.people.findIndex((p) => p.control)].data;
  const r = await finishDuel(duel, control.map((a) => [a[0], "something else", ""]), { save: false });
  const by = (id) => r.people.find((p) => p.id === id);
  assert.equal(by("control").matches, 5);
  assert.equal(by("control").verdict, "passes");
  assert.equal(by("guesser").matches, 0);
  assert.ok(r.people.every((p) => p.answers.length === 5 && p.rows.length === 5));
  assert.equal(r.twin.hits.length, 5);
});

test("demo: the real person passes, an impostor with only internet activity is caught (mock)", async () => {
  // mock players answer with words from what they know; answering with the partner's own mock answers = remembering the same things
  const real = startDemo({ pair: "friends", side: "a", mode: "real", env: MOCK, seed: 3 });
  assert.equal(real.brief.lines.length > 10, true, "the real person sees the shared memories");
  const { mockPlayer } = await import("./live/prompts.mjs");
  const partnerSays = mockPlayer({ kind: "human", me: "jack", other: "emma" }, 5).answers;
  const r = await finishDemo(real.id, partnerSays.map((a) => [a[0], "", ""]));
  assert.equal(r.matches, 5);
  assert.equal(r.verdict, "human");
  // the impostor sees only the internet activity; answering from it is exactly what the twin predicts
  const fake = startDemo({ pair: "friends", side: "a", mode: "impostor", env: MOCK, seed: 3 });
  assert.match(fake.brief.title, /internet activity/);
  const { mockTwin } = await import("./live/prompts.mjs");
  const f = await finishDemo(fake.id, mockTwin({ me: "emma" }, 5).guesses);
  assert.equal(f.verdict, "ai");
  await assert.rejects(finishDemo(fake.id, []), /expired/);
});

test("demo: two real people, each with their own twin (mock)", async () => {
  const { mockTwin } = await import("./live/prompts.mjs");
  assert.throws(() => startPair({ names: ["Ana", ""] }), /both names/);
  assert.throws(() => startPair({ names: ["Ana", "ana"] }), /different/);
  assert.throws(() => startPair({ names: ["Ana", "Bo"], relation: "boss" }), /know each other/);
  // Bo's twin sees Bo's online life; Ana typed nothing in, so her twin has nothing to go on
  const online = ["Instagram: sourdough loaves every weekend", "Spotify: Fontaines DC on repeat", "Strava: parkrun in Heaton Park"];
  const r = startPair({ names: ["Ana", "Bo"], relation: "mother", online: [[], online.join("\n")], env: MOCK, seed: 5 });
  assert.equal(r.questions.length, 5);
  assert.deepEqual(r.people.map((p) => p.relation), ["mother", "child"]);
  assert.match(r.questions.map((q) => q.text).join(" "), /Ana|Bo/);
  // both remember the same specific things: a proven bond, and Ana's empty twin predicts nothing
  const same = Array.from({ length: 5 }, (_, i) => [`grandmas quilt ${i}`, "", ""]);
  const p = await finishPair(r.id, [same, same]);
  assert.equal(p.matches, 5);
  assert.equal(p.verdict, "human");
  assert.equal(p.twinHits[0], 0);
  assert.equal(p.rows[0].answers.length, 2);
  assert.equal(p.rows[0].twins.length, 2);
  // Bo answering only with what's online: Bo's twin predicts it all, and the pair is flagged
  const r2 = startPair({ names: ["Ana", "Bo"], relation: "friend", online: [[], online], env: MOCK, seed: 5 });
  const bo = mockTwin({ me: { name: "Bo", online } }, 5).guesses;
  const p2 = await finishPair(r2.id, [same, bo]);
  assert.equal(p2.verdict, "ai");
  assert.deepEqual(p2.flagged, [1]);
  await assert.rejects(finishPair(r2.id, [same, bo]), /expired/);
  assert.deepEqual(needed(5), { matches: 4, twinHits: 5 });
});

test("demo: in a first check the person joining has no twin yet; the one vouching does", async () => {
  const { mockTwin } = await import("./live/prompts.mjs");
  const online = ["Instagram: sourdough loaves every weekend", "Spotify: Fontaines DC on repeat", "Strava: parkrun in Heaton Park"];
  assert.throws(() => startPair({ names: ["Ana", "Bo"], check: "sometime" }), /first check or a random/);
  // Ana is joining and answers only with what's online: with no twin, nothing can flag her
  const r = startPair({ names: ["Ana", "Bo"], online: [online, []], check: "first", env: MOCK, seed: 5 });
  assert.deepEqual(r.people.map((p) => p.twin), [false, true]);
  const ana = mockTwin({ me: { name: "Ana", online } }, 5).guesses;
  const p = await finishPair(r.id, [ana, ana]);
  assert.equal(p.check, "first");
  assert.equal(p.twinHits[0], null);
  assert.equal(p.rows[0].twins[0], null);
  assert.notEqual(p.verdict, "ai");
  // made-up person, first check: no twin, only the partner's answers decide
  const c = startDemo({ pair: "friends", side: "a", mode: "impostor", check: "first", env: MOCK, seed: 3 });
  assert.equal(c.twin, false);
  const f = await finishDemo(c.id, mockTwin({ me: "emma" }, 5).guesses);
  assert.deepEqual(f.twinHits, [null, null]);
  assert.notEqual(f.verdict, "ai");
});

test("stage: a finished two-person round becomes a judged stage round (mock)", async () => {
  const { buildStage, checksToFlag, loadStage } = await import("./live/stage.mjs");
  const { finishedPair } = await import("./live/demo.mjs");
  // the twin's evidence adds up across checks
  assert.equal(checksToFlag(5, 5), 1);
  assert.equal(checksToFlag(4, 5), 2);
  assert.equal(checksToFlag(1, 5), null);
  // play a round, then build the stage round from it, as POST /api/stage/save does
  const r = startPair({ names: ["Ana", "Bo"], relation: "friend", check: "first", env: MOCK, seed: 5 });
  const same = Array.from({ length: 5 }, (_, i) => [`grandmas quilt ${i}`, "", ""]);
  await finishPair(r.id, [same, same]);
  const f = finishedPair(r.id);
  assert.deepEqual(f.names, ["Ana", "Bo"]);
  const pub = ["Instagram: sourdough loaves every weekend", "Spotify: Fontaines DC on repeat", "Strava: parkrun in Heaton Park"];
  const s = await buildStage({ ...f, publicLines: pub });
  assert.equal(s.questions.length, 5);
  assert.deepEqual(s.summary.matches, { real: 5, fake: 0 });
  assert.deepEqual(s.summary.passes, { real: true, fake: false });
  // the mock AI answers from the same public lines the twin learned from: the twin predicts it, not Ana
  assert.equal(s.summary.twinHits.real, 0);
  assert.equal(s.summary.twinHits.fake, 5);
  assert.equal(s.summary.checksToFlag.fake, 1);
  assert.equal(s.people.joining.name, "Ana");
  // the committed example loads
  assert.equal(loadStage({ example: true }).round.questions.length, 5);
});

test("stage: a twin hit is a specific match only; a generic one is no signal either way", async () => {
  const { twinSummary, loadStage } = await import("./live/stage.mjs");
  const v = (kind) => ({ kind, counts: kind === "specific", pairs: kind ? [{ kind, pair: ["x", "x"] }] : [] });
  const row = (real, fake) => ({ twinReal: v(real), twinFake: v(fake) });
  const t = twinSummary([row(null, "specific"), row("generic", "generic"), row(null, "generic"), row(null, null), row(null, null)]);
  assert.deepEqual(t.twinHits, { real: 0, fake: 1 });
  // the example's random check: of the AI's 4 overlaps with the twin, only Helvellyn/Depot Climbing is specific
  const ck = loadStage({ example: true }).round.checks;
  assert.equal(ck.summary.twinHits.fake, 1);
  assert.equal(ck.questions.filter((q) => q.twinFake.pairs.length).length, 4);
});

test("you vs AI: the profile is cleaned", () => {
  assert.throws(() => cleanProfile({ name: "", partner: { name: "x" } }), /name/);
  const p = cleanProfile({ name: " Me ", partner: { name: "You", relation: "boss", memories: "a\n\nb" }, public: "x\ny", attackers: [{ name: "A", knows: ["phone", "secrets"], prompt: "p" }, { name: "empty" }] });
  assert.equal(p.name, "Me");
  assert.equal(p.partner.relation, "friend");
  assert.deepEqual(p.partner.memories, ["a", "b"]);
  assert.deepEqual(p.public, ["x", "y"]);
  assert.deepEqual(p.attackers, [{ name: "A", knows: ["phone"], prompt: "p" }]);
});

test("live: a missing key is reported before any call", async () => {
  await assert.rejects(chatJSON({ role: "judge", system: "", prompt: "", validate: (x) => x, env: { TWIN_PROVIDER: "groq" } }), /GROQ_API_KEY/);
  assert.equal(publicConfig({ TWIN_PROVIDER: "groq", GROQ_API_KEY: "secret" }).judge.hasKey, true);
  assert.ok(!JSON.stringify(publicConfig({ TWIN_PROVIDER: "groq", GROQ_API_KEY: "secret" })).includes("secret"));
});

test("stage live: three questions dealt, then the presenters, the AI and the room judged (mock)", async () => {
  const { startLive, judgeLive } = await import("./live/stage.mjs");
  const profile = { name: "Ana Pop", public: ["Instagram: hikes in the Apuseni", "Strava: Sunday runs"], partner: { name: "Bo Ionescu", relation: "friend" } };
  const d = startLive({ profile, env: MOCK, seed: 3 });
  assert.equal(d.questions.length, 3);
  assert.deepEqual(d.names, ["Ana Pop", "Bo Ionescu"]);
  await assert.rejects(judgeLive(d.id, { question: 0, joining: ["", "", ""], vouching: ["x"] }), /Both Ana Pop and Bo Ionescu/);
  await assert.rejects(judgeLive("gone", { question: 0 }), /expired/);
  const r = await judgeLive(d.id, { question: 1, joining: ["the blue tent", "pancakes", ""], vouching: ["The Blue Tent", "", ""], room: ["pizza", "", ""] });
  assert.equal(r.verdicts.real.counts, true);
  assert.equal(r.verdicts.room.counts, false);
  assert.equal(r.impostor.length, 3);
  // no guesses from the room: no room column
  const r2 = await judgeLive(d.id, { question: 2, joining: ["a"], vouching: ["b"] });
  assert.equal(r2.room, null);
  assert.equal(r2.verdicts.room, undefined);
  // on stage with no AI reachable: the AI's column says so, and only identical answers count
  const off = startLive({ profile, env: { TWIN_PROVIDER: "groq" }, seed: 3 });
  const r3 = await judgeLive(off.id, { question: 0, joining: ["blue tent", "x", ""], vouching: ["Blue tent", "", ""] });
  assert.equal(r3.local, true);
  assert.equal(r3.impostor, null);
  assert.match(r3.aiError, /GROQ_API_KEY/);
  assert.equal(r3.verdicts.real.counts, true);
  // the slide shows when the AI's answers are in, before anyone picks a card
  const { liveStatus } = await import("./live/stage.mjs");
  assert.equal(liveStatus(d.id).ai, "answered");
  assert.equal(liveStatus(off.id).ai, "failed");
  assert.equal(liveStatus("gone").ai, "expired");
});

test("stage live: the profile's own 3 cards are dealt, and a rehearsal never deals them", async () => {
  const { startLive } = await import("./live/stage.mjs");
  const cards = ["Name 3 things from your last trip with [MEMBER].", "Describe [NEWCOMER] in 3 words.", "Name 3 things you two did last weekend."];
  const profile = { name: "Ana", public: ["x"], partner: { name: "Bo", relation: "friend" }, stage: { questions: cards } };
  const d = startLive({ profile, env: MOCK, seed: 3 });
  assert.deepEqual(d.questions, ["Name 3 things from your last trip with Bo.", "Describe Ana in 3 words.", "Name 3 things you two did last weekend."]);
  for (const seed of [1, 2, 3, 4, 5]) {
    const r = startLive({ profile, env: MOCK, seed, rehearse: true });
    assert.equal(r.rehearse, true);
    assert.equal(r.questions.length, 3);
    assert.ok(r.questions.every((q) => !d.questions.includes(q)), `seed ${seed}: ${r.questions.join(" | ")}`);
  }
});

test("gateway: after a year, real people are trusted and fakes blocked (the stage's world 4)", async () => {
  const { buildWorld } = await import("./core/world.mjs");
  const { simulate } = await import("./core/sim.mjs");
  const { band, endOfYear } = await import("./core/trust.mjs");
  const { tallyWorld } = await import("./core/worlds.mjs");
  const world = buildWorld({ seed: 4 }), e = endOfYear(world, simulate(world));
  const real = e.filter((x) => x.side === "real"), fake = e.filter((x) => x.side === "fake");
  assert.ok(real.length > 50 && fake.length === 30);
  assert.ok(real.every((x) => band(x.v.risk) !== "high"), "no real person ends at high risk");
  assert.ok(fake.every((x) => x.v.removed || band(x.v.risk) === "high"), "every fake ends removed or at high risk");
  // the worker's tally counts every account once, in exactly one band
  const t = tallyWorld(4);
  for (const s of Object.values(t)) assert.equal(s.low + s.medium + s.high, s.n);
  assert.equal(t.real.n + t.cheat.n + t.fake.n, e.length);
});
