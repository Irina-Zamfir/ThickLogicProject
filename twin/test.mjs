// node --test twin/test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, caseOf, checkPoints, partnerEvidence, threshold, twinTest, verdict, weights } from "./core/score.mjs";
import { SCENARIOS, runScenario } from "./sim.mjs";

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
