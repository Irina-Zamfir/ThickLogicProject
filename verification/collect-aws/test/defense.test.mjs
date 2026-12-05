// Alin's network defense on the collection site: verify tree -> flag -> re-verify -> resolve -> remove.
// No real AI: a fake scorer passes every pair unless a test says otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createApi } from "../lambda/handler.mjs";

const bank = JSON.parse(readFileSync(new URL("../../question-bank.json", import.meta.url), "utf8"));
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
const ans = (x, n = 5) => Array.from({ length: n }, (_, i) => [`${x}${i}`, "", ""]);
const secs = (n = 5) => Array(n).fill(10);
const rejects = (p, code) => assert.rejects(p, (e) => e.code === code);

function setup(outcomeFor = () => "passed") {
  const store = memStore();
  const scorer = async (input) => ({ aiGuesses: input.questions.map(() => ["", "", ""]), errors: [], seconds: 0,
    result: { outcome: outcomeFor(input), score: 21, reasons: ["fake"], results: [] } });
  const api = createApi({ store, bank, adminKey: "k", scorer });
  // Vouch `who` (joining or already in) through `by`: a full passed pair.
  async function vouch(who, by, rel = "friend") {
    const exists = store.m.has("person#" + who);
    const r = exists ? await api({ action: "newPair", id: who, member: by, relation: rel })
      : await api({ action: "join", name: who, member: by, relation: rel, consent: true });
    const p = r.pairs.find((x) => x.partner === by && !x.myDone);
    await api({ action: "answer", id: who, pid: p.pid, answers: ans(who, p.questions.length), seconds: secs(p.questions.length) });
    await api({ action: "answer", id: by, pid: p.pid, answers: ans(by, p.questions.length), seconds: secs(p.questions.length) });
    return p.pid;
  }
  return { api, store, vouch };
}

// Put people under a flag exactly as SybilRank's verifyTree leaves them (status flagged + a flag row),
// for tests that need a specific person flagged in a network too small for SybilRank to flag anyone.
async function seedFlag(store, ids, deadline = "2099-01-01T00:00:00.000Z") {
  store.m.set("flag#t1", { pk: "flag#t1", id: "t1", memberIds: ids, bridgeIds: [], source: "sybilrank", avgTrust: 0.1,
    status: "reverifying", deadline, createdAt: "2026-12-05T12:00:00.000Z" });
  for (const id of ids) store.m.set("person#" + id, { ...store.m.get("person#" + id), status: "flagged" });
}

// A human village around the root, and a fake ring that got in through one honest person (bob).
async function network(vouch) {
  for (const h of ["ana", "bob", "cris", "dan", "ela"]) await vouch(h, "raisa");
  await vouch("ana", "cris"); await vouch("bob", "dan"); await vouch("cris", "ela"); await vouch("dan", "ana"); await vouch("ela", "bob");
  await vouch("f1", "bob");                       // the bridge
  await vouch("f2", "f1"); await vouch("f3", "f2"); await vouch("f4", "f3");
  await vouch("f1", "f3"); await vouch("f2", "f4"); await vouch("f3", "f1"); await vouch("f4", "f2");
}

test("SybilRank on the site's network: the fake ring is flagged, bob is its bridge", async () => {
  const { api, vouch } = setup();
  await api({ action: "setupRoot", adminKey: "k", name: "Raisa" });
  await network(vouch);
  const r = await api({ action: "verifyTree", adminKey: "k" });
  const t = (id) => r.run.scores[id].toFixed(2);
  console.log("trust:", Object.keys(r.run.scores).map((id) => `${id} ${t(id)}`).join(", "), "| cutoff", r.run.cutoff.toFixed(2));
  assert.equal(r.run.clusters.length, 1);
  assert.deepEqual(r.run.clusters[0].memberIds, ["f1", "f2", "f3", "f4"]);
  assert.deepEqual(r.run.clusters[0].bridgeIds, ["bob"]);
  // frozen: flagged, not human, can't vouch
  const f1 = await api({ action: "login", id: "f1" });
  assert.equal(f1.me.flagged, true); assert.equal(f1.me.human, false); assert.equal(f1.me.canVouch, false);
  assert.ok(f1.me.notices[0].text.includes("flagged"));
  await rejects(api({ action: "join", name: "Gigi", member: "f1", relation: "friend", consent: true }), "cant_vouch");
  // running it again doesn't flag the same people twice
  const again = await api({ action: "verifyTree", adminKey: "k" });
  assert.equal(again.run.created.length, 0);
});

test("re-verify: passing clears the person; the rest are removed with every consequence", async () => {
  const { api, vouch, store } = setup();
  await api({ action: "setupRoot", adminKey: "k", name: "Raisa" });
  await network(vouch);
  // A real person with a real vouch (cris) and one from f1. With only f1's vouch she'd sit inside the
  // fake region and be flagged too, which is SybilRank working as intended.
  await vouch("gigi", "cris"); await vouch("gigi", "f1");
  await api({ action: "verifyTree", adminKey: "k" });

  // f4 turns out real: re-verifies with ana (outside the flag), fresh questions, no culture
  await rejects(api({ action: "reverify", id: "f4", member: "f3", relation: "friend" }), "cant_vouch"); // f3 is frozen
  const rv = await api({ action: "reverify", id: "f4", member: "ana", relation: "friend" });
  const p = rv.pairs.find((x) => x.kind === "reverify");
  assert.ok(p.questions.every((q) => q.level !== "culture"));
  assert.equal(p.questions.filter((q) => q.level === "recent").length, 2);
  await api({ action: "answer", id: "f4", pid: p.pid, answers: ans("x"), seconds: secs() });
  const after = await api({ action: "answer", id: "ana", pid: p.pid, answers: ans("y"), seconds: secs() });
  assert.equal(after.people.find((x) => x.id === "f4").flagged, false);
  assert.equal(after.people.find((x) => x.id === "ana").vouches, 2, "re-verifying creates no vouch");

  const bobBefore = (await api({ action: "login", id: "bob" })).me;
  const adm = await api({ action: "admin", adminKey: "k" });
  const flagId = adm.flags[0].id;
  await api({ action: "resolveFlag", adminKey: "k", flagId, force: false }).then((r) => assert.equal(r.resolved.skipped, "deadline not reached"));
  const res = await api({ action: "resolveFlag", adminKey: "k", flagId, force: true });
  const rep = res.resolved.report;
  assert.deepEqual(res.resolved.removed.sort(), ["f1", "f2", "f3"]);
  assert.ok(rep.vouchesRevoked >= 6);
  assert.ok(rep.lostVouch.includes("gigi") && rep.lostVouch.includes("f4"));
  // penalties: bob vouched f1 in -> strike, -0.2 trust, and as the bridge of a mostly-fake flag he loses vouching
  assert.deepEqual(rep.penalized.find((x) => x.id === "bob"), { id: "bob", strikes: 1 });
  assert.ok(rep.restricted.includes("bob"));
  const bob = (await api({ action: "login", id: "bob" })).me;
  assert.equal(bob.strikes, bobBefore.strikes + 1); assert.equal(bob.canVouch, false);
  assert.ok(bob.notices.some((n) => n.text.includes("f1, who was removed")));
  await rejects(api({ action: "join", name: "Hana", member: "bob", relation: "friend", consent: true }), "cant_vouch");
  // removed: can't log in, gone from the map, rows kept
  await rejects(api({ action: "login", id: "f1" }), "removed");
  assert.ok(!res.people.some((x) => x.id === "f1"));
  assert.equal(store.m.get("person#f1").status, "removed");
  assert.equal(res.everyone.find((x) => x.id === "f1").status, "removed");
  assert.equal(res.flags[0].status, "confirmed_fake");
  // gigi lost f1's vouch but keeps cris's: still in, with 1 vouch, and told why
  const gigi = res.people.find((x) => x.id === "gigi");
  assert.equal(gigi.inNetwork, true); assert.equal(gigi.vouches, 1);
  assert.ok((await api({ action: "login", id: "gigi" })).me.notices.some((n) => n.text.includes("F1 was removed") || n.text.includes("f1 was removed")));
});

test("someone the root vouched for stays human after passing re-verification (Alin's bug, fixed here)", async () => {
  const { api, vouch, store } = setup();
  await api({ action: "setupRoot", adminKey: "k", name: "Raisa" });
  await vouch("ana", "raisa"); await vouch("bob", "raisa");
  await seedFlag(store, ["ana"]);
  const flagged = (await api({ action: "login", id: "ana" })).me;
  assert.equal(flagged.flagged, true); assert.equal(flagged.human, false);
  // Nobody can flag people by hand: only SybilRank decides.
  await rejects(api({ action: "markFake", adminKey: "k", ids: ["bob"] }), "bad_action");
  const rv = await api({ action: "reverify", id: "ana", member: "bob", relation: "friend" });
  const p = rv.pairs.find((x) => x.kind === "reverify");
  await api({ action: "answer", id: "ana", pid: p.pid, answers: ans("a"), seconds: secs() });
  await api({ action: "answer", id: "bob", pid: p.pid, answers: ans("b"), seconds: secs() });
  const me = (await api({ action: "login", id: "ana" })).me;
  assert.equal(me.flagged, false); assert.equal(me.human, true); assert.equal(me.byRoot, true);
  const adm = await api({ action: "admin", adminKey: "k" });
  assert.equal(adm.flags[0].status, "cleared");
});

test("a failed re-verification can be retried; after the deadline the admin page removes them", async () => {
  let clock = Date.parse("2026-12-05T12:00:00Z");
  const store = memStore();
  let pass = false;
  const scorer = async (i) => ({ aiGuesses: i.questions.map(() => ["", "", ""]), errors: [], seconds: 0,
    result: { outcome: pass || i.questions.some((q) => q.level === "culture") ? "passed" : "failed", score: 5, reasons: [], results: [] } });
  const api = createApi({ store, bank, adminKey: "k", scorer, reverifyHours: 1, now: () => new Date(clock) });
  await api({ action: "setupRoot", adminKey: "k", name: "Raisa" });
  for (const who of ["ana", "bob"]) {
    const r = await api({ action: "join", name: who, member: "raisa", relation: "friend", consent: true });
    await api({ action: "answer", id: who, pid: r.pairs[0].pid, answers: ans(who), seconds: secs() });
    await api({ action: "answer", id: "raisa", pid: r.pairs[0].pid, answers: ans("r"), seconds: secs() });
  }
  await seedFlag(store, ["ana"], new Date(clock + 3600_000).toISOString());
  const rv = await api({ action: "reverify", id: "ana", member: "bob", relation: "friend" });
  const p = rv.pairs.find((x) => x.kind === "reverify");
  await api({ action: "answer", id: "ana", pid: p.pid, answers: ans("a"), seconds: secs() });
  await api({ action: "answer", id: "bob", pid: p.pid, answers: ans("b"), seconds: secs() });
  assert.equal((await api({ action: "login", id: "ana" })).me.flagged, true, "failed: still flagged");
  await api({ action: "reverify", id: "ana", member: "bob", relation: "friend" });       // retry allowed
  // A flagged voucher can't vouch for others meanwhile
  const ana = await api({ action: "login", id: "ana" });
  assert.equal(ana.me.canVouch, false);
  clock += 2 * 3600_000;                                                                 // deadline passes
  const adm = await api({ action: "admin", adminKey: "k" });
  assert.equal(adm.flags[0].status, "confirmed_fake");
  await rejects(api({ action: "login", id: "ana" }), "removed");
  // raisa vouched ana in: strike + notice, but the root is never restricted
  const r = (await api({ action: "login", id: "raisa" })).me;
  assert.equal(r.strikes, 1); assert.equal(r.canVouch, true);
});

test("mock network: only in the admin's mock view, SybilRank catches both AI clusters, removing it leaves real data as it was", async () => {
  const { api, vouch, store } = setup();
  await api({ action: "setupRoot", adminKey: "k", name: "Raisa" });
  await vouch("irina", "raisa");                                   // real data
  const real = await api({ action: "verifyTree", adminKey: "k" }); // the root gets a real trust score
  const snap = () => JSON.stringify([...store.m.entries()].filter(([k]) => !k.startsWith("config#version")), (k, v) => (v === null && k !== "" ? undefined : v));
  const before = snap();

  const loaded = await api({ action: "loadSample", adminKey: "k" });
  assert.equal(loaded.mock, true);
  assert.equal(loaded.sampleLoaded, true);
  assert.equal(loaded.everyone.length, 47, "the root and 46 mock people, no real people");
  assert.ok(!loaded.everyone.some((p) => p.id === "irina"));
  assert.ok(loaded.everyone.filter((p) => !p.root).every((p) => p.id.startsWith("mock-")));
  await rejects(api({ action: "loadSample", adminKey: "k" }), "sample_loaded");
  assert.equal(loaded.export.length, 0, "mock pairs are never exported");

  // The real network doesn't see the mock: not the admin's real view, not anyone's page, no logins.
  const realView = await api({ action: "admin", adminKey: "k" });
  assert.equal(realView.mock, false);
  assert.deepEqual(realView.everyone.map((p) => p.id).sort(), ["irina", "raisa"]);
  assert.equal(realView.sampleLoaded, true);
  const page = await api({ action: "login", id: "raisa" });
  assert.deepEqual(page.people.map((p) => p.id).sort(), ["irina", "raisa"]);
  await rejects(api({ action: "login", id: "mock-ana" }), "bad_login");
  await assert.rejects(api({ action: "join", name: "Zoe", member: "mock-ana", relation: "friend", consent: true }), (e) => e.code !== undefined && e.code !== "bad_action");
  assert.ok(!store.m.has("person#zoe"), "nobody can join through a mock person");

  const r = await api({ action: "verifyTree", adminKey: "k", mock: true });
  // exactly the two AI clusters, nobody else
  const found = Object.fromEntries(r.run.clusters.map((c) => [c.memberIds.join(","), c.bridgeIds.join(",")]));
  assert.deepEqual(found, { "mock-costel,mock-iulia,mock-marcel,mock-matei,mock-sorin,mock-vlad": "mock-bogdan",
    "mock-denis,mock-florin,mock-gabi,mock-lucian,mock-robert": "mock-sofia,mock-tudor" });
  const ring = r.flags.find((f) => f.memberIds.includes("mock-vlad"));
  // a mock flag can't be resolved from the real view
  const wrong = await api({ action: "resolveFlag", adminKey: "k", flagId: ring.id, force: true });
  assert.equal(wrong.resolved.skipped, "no such flag here");
  const res = await api({ action: "resolveFlag", adminKey: "k", flagId: ring.id, force: true, mock: true });
  assert.deepEqual(res.resolved.removed.sort(), ["mock-costel", "mock-iulia", "mock-marcel", "mock-matei", "mock-sorin", "mock-vlad"]);
  assert.ok(res.resolved.report.restricted.includes("mock-bogdan"));
  assert.equal((await api({ action: "admin", adminKey: "k" })).flags.length, 0, "mock flags don't show in the real view");
  assert.equal(real.everyone.find((p) => p.id === "raisa").trust, (await api({ action: "admin", adminKey: "k" })).everyone.find((p) => p.id === "raisa").trust,
    "the root's real trust isn't touched by the mock");

  const cleared = await api({ action: "clearSample", adminKey: "k" });
  assert.equal(cleared.sampleLoaded, false);
  assert.deepEqual(cleared.everyone.map((p) => p.id).sort(), ["irina", "raisa"]);
  assert.equal(snap(), before, "real data is exactly as before");
});
