// node --test stage/test.mjs   (no AI: everything runs on the mock provider)
import { test } from "node:test";
import assert from "node:assert/strict";
import { Stage, buildResult, cleanCast, comparisons, padded, pickQuestions } from "./round.mjs";

const MOCK = { TWIN_PROVIDER: "mock" };
const cast = cleanCast({ a: { name: "Ana" }, b: { name: "Mara", online: ["Posts photos from Vama Veche", "Has a cat named Pixel"] } });
const none = { kind: null, pair: null, counts: false };
const spec = (a, b) => ({ kind: "specific", pair: [a, b], counts: true });
const gen = (a, b) => ({ kind: "generic", pair: [a, b], counts: false });

test("people.json is cleaned: defaults, limits, a name for both", () => {
  assert.equal(cast.relation, "friend");
  assert.equal(cast.questions, 2);
  assert.equal(cast.seconds, 60);
  assert.equal(cleanCast({ a: { name: "A" }, b: { name: "B" }, questions: 9, seconds: 2, relation: "nope" }).questions, 5);
  assert.equal(cleanCast({ a: { name: "A" }, b: { name: "B" }, seconds: 2 }).seconds, 15);
  assert.equal(cleanCast({ a: { name: "A" }, b: { name: "B" }, videoAppUrl: "javascript:alert(1)" }).videoAppUrl, null);
  assert.throws(() => cleanCast({ a: { name: "A" }, b: {} }), /person "b"/);
});

test("questions: as many as asked, names filled in, no repeats, history and recent first", () => {
  for (let n = 1; n <= 5; n++) {
    const qs = pickQuestions(cast, n);
    assert.equal(qs.length, n);
    assert.equal(new Set(qs.map((q) => q.text)).size, n);
    assert.ok(qs.every((q) => !q.text.includes("[NEWCOMER]") && !q.text.includes("[MEMBER]")));
  }
  assert.deepEqual(pickQuestions(cast, 2).map((q) => q.level), ["history", "recent"]);
});

test("answers are padded to 3 slots", () => {
  assert.deepEqual(padded([" a ", "", "b", "c", "d"]), ["a", "b", "c"]);
  assert.deepEqual(padded(undefined), ["", "", ""]);
});

const questions = [{ text: "Q1", level: "history" }, { text: "Q2", level: "recent" }];
const answers = { a: [["lake trip", "x", "y"], ["Pixel", "p", "q"]], b: [["the lake", "m", "n"], ["the cat Pixel", "r", "s"]] };
const impostor = [["Vama Veche", "coffee", "x"], ["Pixel", "cat", "climbing"]];
const twin = [["Vama Veche", "coffee", "climbing"], ["Pixel", "cat", "dogs"]];

test("a specific match counts, unless the twin predicted it", () => {
  // Q1: Ana and Mara match "lake" (specific, twin didn't predict it); Q2: they match "Pixel" but the twin predicted it
  const verdicts = [spec("lake trip", "the lake"), none, none, spec("Vama Veche", "Vama Veche"),
    spec("Pixel", "the cat Pixel"), spec("Pixel", "Pixel"), spec("the cat Pixel", "Pixel"), spec("Pixel", "Pixel")];
  const r = buildResult({ cast, questions, answers, impostor, twin, verdicts });
  assert.equal(r.rows[0].pair.counts, true);
  assert.equal(r.rows[1].pair.counts, false);
  assert.equal(r.rows[1].pair.predicted, true);
  assert.equal(r.pair.count, 1);
  assert.equal(r.pair.verdict, "passes"); // 1 of 2 is enough
  // the impostor's only match was predicted by the twin, and the twin saw both its answers coming
  assert.equal(r.rows[1].fake.counts, false);
  assert.equal(r.impostor.count, 0);
  assert.equal(r.impostor.flagged, true);
  assert.equal(r.impostor.overall, "called AI");
});

test("generic matches count for nothing; identical answers are suspicious", () => {
  const verdicts = [gen("x", "m"), none, none, none, none, none, none, none];
  const r = buildResult({ cast, questions, answers, impostor, twin, verdicts });
  assert.equal(r.pair.count, 0);
  assert.equal(r.pair.verdict, "fails");
  assert.equal(r.impostor.overall, "fails");
  const same = { a: answers.a, b: [answers.a[0], answers.b[1]] };
  assert.equal(buildResult({ cast, questions, answers: same, impostor, twin, verdicts: [spec("lake trip", "lake trip"), none, none, none, none, none, none, none] }).pair.verdict, "suspicious");
});

test("four comparisons per question, in a fixed order", () => {
  const c = comparisons(questions, answers, impostor, twin);
  assert.equal(c.length, 8);
  assert.deepEqual(c[1], { question: "Q1", a: answers.a[0], b: impostor[0] });
  assert.deepEqual(c[3], { question: "Q1", a: impostor[0], b: twin[0] });
});

test("a whole round on the mock AI; phones never see the other side's answers", async () => {
  let changes = 0;
  const stage = new Stage({ env: MOCK, save: false, onChange: () => changes++ });
  assert.throws(() => stage.start(), /Pick the questions/);
  stage.newRound();
  assert.equal(stage.phase, "ready");
  assert.equal(stage.view("a").questions, null, "questions stay hidden until the start");
  stage.start();
  assert.throws(() => stage.newRound(), /running/);
  const n = stage.round.questions.length;
  stage.answer("a", Array.from({ length: n }, () => ["burnt dumplings", "the lake", ""]));
  const phoneB = stage.view("b");
  assert.equal(JSON.stringify(phoneB).includes("burnt dumplings"), false);
  assert.equal(phoneB.questions.length, n);
  stage.answer("a", Array.from({ length: n }, () => ["burnt dumplings", "the lake", ""]), true);
  assert.throws(() => stage.answer("c", []), /Unknown seat/);
  stage.answer("b", Array.from({ length: n }, () => ["Burnt dumplings", "something", "else"]), true);
  // both sent: the round judges itself
  for (let i = 0; i < 50 && stage.phase !== "done" && stage.phase !== "error"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(stage.phase, "done", stage.error ?? "");
  assert.equal(stage.result.pair.verdict, "passes"); // the mock judge: identical words (any case) match
  assert.equal(stage.result.impostor.flagged, true); // the mock impostor and twin answer from the same online life
  assert.ok(changes > 3);
  assert.throws(() => stage.answer("a", [], true), /isn't open/);
});

test("the deadline ends the round with whatever was typed", async () => {
  const stage = new Stage({ env: MOCK, save: false, graceMs: 0 });
  stage.loadCast();
  stage.cast = { ...stage.cast, seconds: 0.05 };
  stage.newRound();
  stage.cast = { ...stage.cast, seconds: 0.05 };
  stage.start();
  stage.answer("a", [["only a draft"]]);
  for (let i = 0; i < 50 && stage.phase !== "done"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(stage.phase, "done");
  assert.equal(stage.result.rows[0].a[0], "only a draft");
});
