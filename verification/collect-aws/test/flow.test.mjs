// Offline test of the API with an in-memory store: node --test test/
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi, nameId } from "../lambda/handler.mjs";

function memStore() {
  const m = new Map();
  return {
    m,
    async get(pk) { return m.has(pk) ? structuredClone(m.get(pk)) : null; },
    async put(item, { unique } = {}) { if (unique && m.has(item.pk)) throw Object.assign(new Error("exists"), { code: "exists" }); m.set(item.pk, structuredClone(item)); },
    async setFields(pk, f) { m.set(pk, { ...m.get(pk), ...f }); },
    async delete(pk) { m.delete(pk); },
    async bump(pk) { const cur = m.get(pk); m.set(pk, { pk, v: (cur?.v ?? 0) + 1 }); },
    async scan(prefix = "") { return [...m.values()].filter((i) => i.pk.startsWith(prefix)).map((i) => structuredClone(i)); },
  };
}
const bank = JSON.parse(readFileSync(new URL("../../question-bank.json", import.meta.url), "utf8"));
// Fake AI check (no real calls): passes unless told otherwise.
const fakeScorer = (outcome = "passed", calls = []) => async (input) => {
  calls.push(input);
  return { aiGuesses: input.questions.map(() => ["x", "y", "z"]), errors: [], seconds: 0.1,
    result: { outcome, score: outcome === "passed" ? 21 : 2, reasons: [`fake ${outcome}`], results: [] } };
};
const fresh = (opts = { requirePin: true }) => { const store = memStore(); return { store, api: createApi({ store, bank, adminKey: "secret-admin", scorer: fakeScorer(), ...opts }) }; };
const ans = (x) => Array.from({ length: 5 }, (_, i) => [`${x}${i}`, "", ""]);
const secs = Array(5).fill(12.3);
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

test("nameId", () => {
  assert.equal(nameId("Ana Maria"), "ana-maria");
  assert.equal(nameId("  Ștefan "), "stefan");
  assert.equal(nameId("Raisa"), "raisa");
  assert.equal(nameId("!!!"), "");
});

test("full flow: root, join by ID, both answer, export", async () => {
  const { api, store } = fresh();
  assert.deepEqual(await api({ action: "state" }), { open: false });
  await rejects(api({ action: "setupRoot", adminKey: "nope", name: "Raisa", pin: "1234" }), "not_admin");
  const root = await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  assert.equal(root.me.id, "raisa"); assert.equal(root.me.root, true);
  await rejects(api({ action: "setupRoot", adminKey: "secret-admin", name: "X", pin: "1234" }), "has_root");

  await rejects(api({ action: "join", name: "Ana", pin: "5555", member: "nobody", relation: "friend", consent: true }), "no_voucher");
  await rejects(api({ action: "join", name: "Ana", pin: "5555", member: "raisa", relation: "friend", consent: false }), "no_consent");
  await rejects(api({ action: "join", name: "Ana", pin: "12", member: "raisa", relation: "friend", consent: true }), "bad_pin");
  const ana = await api({ action: "join", name: "Ana", pin: "5555", member: "Raisa", relation: "friend", consent: true });
  assert.equal(ana.me.id, "ana");
  assert.equal(ana.pairs.length, 1);
  const pid = ana.pairs[0].pid;
  assert.equal(ana.pairs[0].questions.length, 5);
  assert.ok(ana.pairs[0].questions.every((q) => !q.text.includes("[")), "names filled in");
  await rejects(api({ action: "join", name: "ana", pin: "9999", member: "raisa", relation: "friend", consent: true }), "name_taken");

  // Ana isn't in the network until the pair is complete, so nobody can join through her.
  await rejects(api({ action: "join", name: "Bob", pin: "1111", member: "ana", relation: "friend", consent: true }), "not_in_network");

  // Raisa sees the same questions waiting.
  const r1 = await api({ action: "login", id: "raisa", pin: "1234" });
  assert.deepEqual(r1.pairs[0].questions, ana.pairs[0].questions);
  assert.equal(r1.pairs[0].role, "member");

  await rejects(api({ action: "answer", id: "ana", pin: "5555", pid, answers: [["a"]], seconds: secs }), "bad_answers");
  await api({ action: "answer", id: "ana", pin: "5555", pid, answers: ans("a"), seconds: secs });
  await rejects(api({ action: "answer", id: "ana", pin: "5555", pid, answers: ans("a"), seconds: secs }), "already_answered");
  const done = await api({ action: "answer", id: "raisa", pin: "1234", pid, answers: ans("r"), seconds: secs });
  assert.equal(done.pairs[0].myDone && done.pairs[0].theirDone, true);
  assert.equal(done.pairs[0].questions, undefined, "questions hidden after answering");

  // Now Ana is in, and Bob can join through her.
  const bob = await api({ action: "join", name: "Bob", pin: "1111", member: "ana", relation: "cousin", consent: true });
  await rejects(api({ action: "answer", id: "bob", pin: "1111", pid, answers: ans("b"), seconds: secs }), "no_pair");
  assert.equal(bob.people.find((p) => p.id === "ana").vouches, 1);
  // Vouched for by the root: human straight away, but not a root.
  const anaNow = bob.people.find((p) => p.id === "ana");
  assert.equal(anaNow.human, true); assert.equal(anaNow.byRoot, true); assert.equal(anaNow.root, false);
  // Bob is waiting on Ana (not the root), so he is not human yet.
  assert.equal(bob.me.human, false);

  // Nothing in a normal reply exposes answers or PINs.
  const s = JSON.stringify(bob);
  assert.ok(!s.includes("pinHash") && !s.includes("salt") && !s.includes('"a0"') && !s.includes('"r0"'));

  await rejects(api({ action: "admin", adminKey: "wrong" }), "not_admin");
  const adm = await api({ action: "admin", adminKey: "secret-admin" });
  assert.equal(adm.export.length, 1);
  const row = adm.export[0];
  assert.equal(row.answersA[0][0], "a0"); assert.equal(row.answersB[0][0], "r0");
  assert.deepEqual(row.names, { newcomer: "Ana", member: "Raisa" });
  assert.equal(row.aiGuesses.length, 5);
  assert.equal(adm.pairs.length, 2);

  // Live updates: every write bumps the version; edges show who vouched for whom.
  const v = (await api({ action: "ping" })).v;
  assert.ok(v >= 5, `version bumped on each write (got ${v})`);
  assert.deepEqual(bob.edges.map((e) => [e.from, e.to, e.done]).sort(), [["ana", "raisa", true], ["bob", "ana", false]]);
  await api({ action: "newPair", id: "bob", pin: "1111", member: "raisa", relation: "friend" });
  assert.equal((await api({ action: "ping" })).v, v + 1);

  // Bob gets one vouch from Ana (not the root): in the network, but not human until 3 vouches.
  const pidAB = (await api({ action: "login", id: "bob", pin: "1111" })).pairs.find((p) => p.partner === "ana").pid;
  await api({ action: "answer", id: "bob", pin: "1111", pid: pidAB, answers: ans("b"), seconds: secs });
  const b2 = await api({ action: "answer", id: "ana", pin: "5555", pid: pidAB, answers: ans("a"), seconds: Array(5).fill(29.5) });
  const bobNow = b2.people.find((p) => p.id === "bob");
  assert.equal(bobNow.inNetwork, true); assert.equal(bobNow.human, false); assert.equal(bobNow.vouches, 1);
  // The timer is 30 s now: 40 s per question is rejected.
  const pidBR = (await api({ action: "login", id: "bob", pin: "1111" })).pairs.find((p) => p.partner === "raisa").pid;
  await rejects(api({ action: "answer", id: "bob", pin: "1111", pid: pidBR, answers: ans("b"), seconds: Array(5).fill(40) }), "bad_seconds");
});

test("voucher says they don't know the newcomer", async () => {
  const { api } = fresh();
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  const eve = await api({ action: "join", name: "Eve", pin: "4444", member: "raisa", relation: "friend", consent: true });
  const pid = eve.pairs[0].pid;
  await api({ action: "answer", id: "eve", pin: "4444", pid, answers: ans("e"), seconds: secs });
  // Only the voucher can decline.
  await rejects(api({ action: "decline", id: "eve", pin: "4444", pid }), "no_pair");
  const r = await api({ action: "decline", id: "raisa", pin: "1234", pid });
  assert.equal(r.pairs[0].declined, true);
  assert.equal(r.pairs[0].questions, undefined);
  await rejects(api({ action: "answer", id: "raisa", pin: "1234", pid, answers: ans("r"), seconds: secs }), "declined");
  // Eve sees it, isn't in the network, can't ask Raisa again, and it's left out of the map and export.
  const e2 = await api({ action: "login", id: "eve", pin: "4444" });
  assert.equal(e2.pairs[0].declined, true);
  assert.equal(e2.people.find((p) => p.id === "eve").inNetwork, false);
  assert.equal(e2.edges.length, 0);
  await rejects(api({ action: "newPair", id: "eve", pin: "4444", member: "raisa", relation: "friend" }), "duplicate");
  const adm = await api({ action: "admin", adminKey: "secret-admin" });
  assert.equal(adm.pairs[0].declined, true); assert.equal(adm.export.length, 0);
});

test("without PINs (the current setting): join and log in with just a name and an ID", async () => {
  const { api, store } = fresh({});
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa" });
  const ana = await api({ action: "join", name: "Ana", member: "raisa", relation: "friend", consent: true });
  assert.equal(ana.me.id, "ana");
  assert.equal(store.m.get("person#ana").pinHash, undefined);
  const r = await api({ action: "login", id: "Raisa" });
  assert.equal(r.pairs.length, 1);
  await rejects(api({ action: "login", id: "nobody" }), "bad_login");
  await rejects(api({ action: "join", name: "Ana", member: "raisa", relation: "friend", consent: true }), "name_taken");
});

test("the AI check runs once the voucher answers; only a pass counts", async () => {
  const calls = [];
  let outcome = "failed";
  const { api } = fresh({ scorer: (i) => fakeScorer(outcome, calls)(i) });
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa" });
  const ana = await api({ action: "join", name: "Ana", member: "raisa", relation: "friend", consent: true });
  const pid = ana.pairs[0].pid;
  await api({ action: "answer", id: "ana", pid, answers: ans("a"), seconds: secs });
  assert.equal(calls.length, 0, "no check until both answered");
  const r = await api({ action: "answer", id: "raisa", pid, answers: ans("r"), seconds: secs });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].answersA[0], ["a0", "", ""]); assert.deepEqual(calls[0].answersB[0], ["r0", "", ""]);
  assert.equal(calls[0].relation, "friend");
  assert.equal(r.pairs[0].scoring, "done"); assert.equal(r.pairs[0].outcome, "failed");
  // Failed: no vouch, not in the network, no line on the map, but Ana may try again with Raisa.
  const ana2 = await api({ action: "login", id: "ana" });
  assert.equal(ana2.me.vouches, 0); assert.equal(ana2.me.human, false); assert.equal(ana2.edges.length, 0);
  outcome = "passed";
  const retry = await api({ action: "newPair", id: "ana", member: "raisa", relation: "friend" });
  const pid2 = retry.pairs.find((p) => p.pid !== pid).pid;
  await rejects(api({ action: "newPair", id: "ana", member: "raisa", relation: "friend" }), "duplicate");
  await api({ action: "answer", id: "raisa", pid: pid2, answers: ans("r"), seconds: secs });
  const ana3 = await api({ action: "answer", id: "ana", pid: pid2, answers: ans("a"), seconds: secs });
  assert.equal(calls.length, 2, "the newcomer answering second also triggers the check");
  assert.equal(ana3.me.byRoot, true); assert.equal(ana3.me.human, true);
  assert.equal(ana3.pairs.find((p) => p.pid === pid2).score, 21);
  const adm = await api({ action: "admin", adminKey: "secret-admin" });
  assert.equal(adm.export.length, 1); assert.deepEqual(adm.export[0].aiGuesses[0], ["x", "y", "z"]);
  assert.equal(adm.export[0].check.outcome, "passed");
});

test("a check that errors can be re-run by the admin; no scorer means not checked", async () => {
  let fail = true;
  const { api } = fresh({ scorer: async (i) => { if (fail) throw new Error("overloaded"); return fakeScorer()(i); } });
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa" });
  const pid = (await api({ action: "join", name: "Ana", member: "raisa", relation: "friend", consent: true })).pairs[0].pid;
  await api({ action: "answer", id: "ana", pid, answers: ans("a"), seconds: secs });
  const r = await api({ action: "answer", id: "raisa", pid, answers: ans("r"), seconds: secs });
  assert.equal(r.pairs[0].scoring, "error"); assert.equal(r.me.vouches, 0);
  const admErr = await api({ action: "admin", adminKey: "secret-admin" });
  assert.deepEqual(admErr.pairs[0].checkErrors, ["overloaded"]);
  fail = false;
  await rejects(api({ action: "recheck", adminKey: "nope", pid }), "not_admin");
  const adm = await api({ action: "recheck", adminKey: "secret-admin", pid });
  assert.equal(adm.pairs[0].scoring, "done"); assert.equal(adm.pairs[0].outcome, "passed");

  const { api: api2 } = fresh({ scorer: null });
  await api2({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa" });
  const pid2 = (await api2({ action: "join", name: "Bo", member: "raisa", relation: "friend", consent: true })).pairs[0].pid;
  await api2({ action: "answer", id: "bo", pid: pid2, answers: ans("b"), seconds: secs });
  const r2 = await api2({ action: "answer", id: "raisa", pid: pid2, answers: ans("r"), seconds: secs });
  assert.equal(r2.pairs[0].scoring, "unavailable"); assert.equal(r2.people.find((p) => p.id === "bo").inNetwork, false);
});

test("wrong PIN locks after 8 tries", async () => {
  const { api } = fresh();
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  for (let i = 0; i < 8; i++) await rejects(api({ action: "login", id: "raisa", pin: "0000" }), "bad_login");
  await rejects(api({ action: "login", id: "raisa", pin: "1234" }), "locked");
});

test("unknown action and self-vouch", async () => {
  const { api } = fresh();
  await rejects(api({ action: "dropTables" }), "bad_action");
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  await rejects(api({ action: "join", name: "Raisa", pin: "1234", member: "raisa", relation: "friend", consent: true }), "name_taken");
  await rejects(api({ action: "join", name: "Cat", pin: "1234", member: "cat", relation: "friend", consent: true }), "self");
});

test("each side sees its own relation: 'Raisa is my mother' -> Raisa sees 'my son or daughter'", async () => {
  const { api } = fresh({ requirePin: false });
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  const ana = await api({ action: "join", name: "Ana", member: "raisa", relation: "mother", consent: true });
  assert.equal(ana.pairs[0].theyAre, "mother");
  const raisa = await api({ action: "login", id: "raisa", pin: "1234" });
  assert.equal(raisa.pairs[0].relation, "mother");
  assert.equal(raisa.pairs[0].theyAre, "child");
  const admin = await api({ action: "admin", adminKey: "secret-admin" });
  assert.equal(admin.pairs[0].inverse, "child");
  assert.deepEqual([admin.edges[0].relation, admin.edges[0].inverse], ["mother", "child"]);
  // Questions are still chosen from the newcomer's side (Raisa is Ana's mother).
  assert.ok(ana.pairs[0].questions.some((q) => q.id.startsWith("ro-mother-")));
});

test("AI attack: the impostor answers first, the member answers, the normal check decides", async () => {
  const seen = [];
  const impostor = async (input) => { seen.push(input); return { answers: input.questions.map(() => ["sarmale", "football", "funny"]), seconds: 4 }; };
  const { api } = fresh({ requirePin: false, impostor, scorer: fakeScorer("failed") });
  await api({ action: "setupRoot", adminKey: "secret-admin", name: "Raisa", pin: "1234" });
  await rejects(api({ action: "aiAttack", adminKey: "nope", name: "Andrei", target: "raisa", relation: "friend" }), "not_admin");
  const r = await api({ action: "aiAttack", adminKey: "secret-admin", name: "Andrei", target: "raisa", relation: "friend", known: "likes football" });
  assert.equal(r.attacker, "andrei"); assert.equal(seen[0].names.member, "Raisa"); assert.equal(seen[0].known, "likes football");
  assert.equal(r.attacks.length, 1); assert.equal(r.attacks[0].memberDone, false);
  // The member sees an ordinary request and answers it; then the check runs.
  const raisa = await api({ action: "login", id: "raisa", pin: "1234" });
  const p = raisa.pairs.find((x) => x.partner === "andrei");
  assert.equal(p.role, "member"); assert.equal(p.questions.length, 5);
  await api({ action: "answer", id: "raisa", pin: "1234", pid: p.pid, answers: ans("r"), seconds: secs });
  const adm = await api({ action: "admin", adminKey: "secret-admin" });
  const t = adm.attacks[0];
  assert.equal(t.outcome, "failed"); assert.deepEqual(t.aiAnswers[0], ["sarmale", "football", "funny"]); assert.ok(t.humanAnswers);
  assert.equal(adm.everyone.find((x) => x.id === "andrei").status, "joining", "the AI never gets in");
  // A second attack with the same name gets its own ID.
  assert.equal((await api({ action: "aiAttack", adminKey: "secret-admin", name: "Andrei", target: "raisa", relation: "friend" })).attacker, "andrei-2");
});

test("AI agents: Fake-Irina waits for the real Raisa, the untrained coworker fails, reruns start fresh", async () => {
  const demoData = JSON.parse(readFileSync(new URL("../demo-data.json", import.meta.url), "utf8"));
  const cast = JSON.parse(readFileSync(new URL("../demo-agents.json", import.meta.url), "utf8"));
  const calls = [];
  const agent = async (input) => { calls.push(input); return { answers: input.questions.map(() => ["a", "b", "c"]), seconds: 2 }; };
  const { api, store } = fresh({ requirePin: false, agent, scorer: fakeScorer("failed"), cast, demoData });
  const key = { adminKey: "secret-admin" };
  await api({ action: "resetDemo", ...key });
  const done = async () => { for (let i = 0; i < 400; i++) { if (!(await store.get("config#scenario")).running) return; await new Promise((r) => setTimeout(r, 5)); } throw new Error("scenario hung"); };

  // 1. Fake-Irina answers, then waits for the real Raisa (no simulated Raisa).
  await api({ action: "runScenario", ...key, name: "fakeIrina" }); await done();
  assert.equal(calls.length, 1); assert.equal(calls[0].persona, "impostor"); assert.equal(calls[0].names.member, "Raisa");
  let adm = await api({ action: "admin", ...key });
  let t = adm.attacks.find((x) => x.scenario === "fakeIrina");
  assert.equal(t.attacker, "irina-2"); assert.equal(t.newcomerDone, true); assert.equal(t.memberDone, false);
  const raisa = await api({ action: "login", id: "raisa" });
  const req = raisa.pairs.find((p) => p.partner === "irina-2");
  assert.equal(req.role, "member"); assert.equal(req.theyAre, "friend");
  await api({ action: "answer", id: "raisa", pid: req.pid, answers: ans("r"), seconds: secs });
  adm = await api({ action: "admin", ...key });
  t = adm.attacks.find((x) => x.scenario === "fakeIrina");
  assert.equal(t.outcome, "failed"); assert.ok(t.humanAnswers);
  assert.equal(adm.everyone.find((p) => p.id === "irina-2").status, "joining");

  // 2. The untrained coworker: Elisabeta is simulated from memory; the AI knows nothing.
  await api({ action: "runScenario", ...key, name: "coworker" }); await done();
  const [atk, hum] = calls.slice(1);
  assert.equal(atk.knowledge, ""); assert.equal(hum.persona, "human"); assert.equal(hum.names.member, "Elisabeta");
  adm = await api({ action: "admin", ...key });
  assert.equal(adm.attacks.find((x) => x.scenario === "coworker").outcome, "failed");

  // Running again starts fresh: same IDs, one card each.
  await api({ action: "runScenario", ...key, name: "fakeIrina" }); await done();
  adm = await api({ action: "admin", ...key });
  assert.equal(adm.attacks.filter((x) => x.scenario === "fakeIrina").length, 1);
  assert.ok(adm.everyone.some((p) => p.id === "irina-2")); assert.ok(!adm.everyone.some((p) => p.id === "irina-3"));

  adm = await api({ action: "resetDemo", ...key });
  assert.equal(adm.everyone.length, 12); assert.equal(adm.attacks.length, 0);
});
