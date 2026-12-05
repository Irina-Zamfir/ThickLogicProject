// Memory Pairs API: all the rules live here, the page only calls it.
// One POST endpoint (/api on the local server), body {action, ...}.
// IDs are names: lowercase, no diacritics ("Ana Maria" -> "ana-maria"). A PIN proves who you are.
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from "node:crypto";
import { buildGraph, findSuspiciousClusters, sybilrank, BRIDGE_MIN_FAKE_RATIO, REFLAG_COOLDOWN_DAYS,
  STRIKES_TO_RESTRICT, TRUST_PENALTY_PER_STRIKE } from "./defense.mjs";

export const RELATIONS = ["mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle", "child",
  "partner", "friend", "roommate", "classmate", "teacher", "coworker", "neighbor"];
// The other side of a relation: a pair stores what the member is to the newcomer (relation) and
// what the newcomer is to the member (inverse). "Ana is my mother" -> Ana sees "my son or daughter".
// Some inverses aren't in RELATIONS (parent, grandchild, niece_nephew, student): they are only shown,
// never picked, because questions are always chosen from the newcomer's side.
export const INVERSE = { mother: "child", father: "child", child: "parent", grandparent: "grandchild",
  aunt_uncle: "niece_nephew", teacher: "student", sibling: "sibling", cousin: "cousin", partner: "partner",
  friend: "friend", roommate: "roommate", classmate: "classmate", coworker: "coworker", neighbor: "neighbor" };
export const inverseOf = (p) => p.inverse ?? INVERSE[p.relation] ?? p.relation;
// Same mixes as verification/src/constants.ts LEVEL_MIX. Re-verification asks for fresh, private details.
const MIXES = {
  join: [["culture", 1], ["history", 2], ["recent", 1], ["perspective", 1]],
  reverify: [["history", 1], ["recent", 2], ["perspective", 2]],
};
const SLOTS = 3, MAX_ANSWER = 80, MAX_SECONDS = 30, NEED = 3, MAX_FAILS = 8, LOCK_MS = 15 * 60 * 1000;
const ACTIVE = ["open", "reverifying"]; // flag statuses that still freeze people

export class ApiError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (code, msg) => new ApiError(400, code, msg);

export function nameId(name) {
  return String(name ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "");
}
const cleanName = (n) => String(n ?? "").trim().replace(/\s+/g, " ").slice(0, 40);
const hashPin = (pin, salt) => scryptSync(String(pin), salt, 32).toString("hex");
function sameSecret(a, b) {
  const x = createHash("sha256").update(String(a)).digest(), y = createHash("sha256").update(String(b)).digest();
  return timingSafeEqual(x, y);
}
function checkPinFormat(pin) {
  if (!/^\d{4,8}$/.test(String(pin ?? ""))) throw bad("bad_pin", "The PIN must be 4 to 8 digits.");
}

function shuffle(a) {
  a = a.slice();
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
export function pickQuestions(bank, relation, names, kind = "join") {
  const ro = bank.romanian, out = [];
  for (const [level, need] of MIXES[kind]) {
    const pool = (key, slug) => (ro[key]?.[level] ?? []).map((q, i) => ({
      id: `ro-${slug}-${level}-${String(i + 1).padStart(2, "0")}`, level, answerType: q.answerType,
      text: q.text.replaceAll("[NEWCOMER]", names.newcomer).replaceAll("[MEMBER]", names.member),
    }));
    out.push(...[...shuffle(pool(relation, relation)), ...shuffle(pool("_any", "any"))].slice(0, need));
  }
  return out;
}

// requirePin: off for now (log in with just your ID). Turn it on before sharing the link widely,
// or anyone can type any ID and answer as that person.
// scorer: async ({questions, relation, answersA, answersB}) => {aiGuesses, result, errors, seconds}
// (verification.mjs scorePair with Claude). Called once both people have answered. Without one,
// pairs wait in "unavailable" until the admin re-checks them.
// reverifyHours: how long a flagged person has to re-verify (Alin: 48 h; the admin can resolve sooner).
// impostor: async ({questions, relation, names, known}) => {answers, seconds} (verification.mjs
// impostorAnswers with Claude). Powers the admin's "Let an AI try to join" demo.
// agent: async ({persona, role, questions, relation, names, knowledge}) => {answers, seconds}
// (verification.mjs agentAnswers). cast: demo-agents.json. demoData: demo-data.json (for reset).
export function createApi({ store, bank, adminKey, requirePin = false, scorer = null, impostor = null, agent = null, cast = null, demoData = null, reverifyHours = 48, now = () => new Date() }) {
  const iso = () => now().toISOString();
  const requireAdmin = (key) => {
    if (!adminKey || !key || !sameSecret(key, adminKey)) throw new ApiError(403, "not_admin", "Wrong admin key.");
  };

  // A PIN is stored only when one is given; with requirePin off, nobody is asked for one.
  function pinFields(pin) {
    if (!/^\d{4,8}$/.test(String(pin ?? ""))) return {};
    const salt = randomBytes(16).toString("hex");
    return { salt, pinHash: hashPin(pin, salt) };
  }

  async function auth(id, pin) {
    const p = await store.get("person#" + nameId(id));
    if (!p || p.sample) throw new ApiError(403, "bad_login", requirePin ? "No one with that name, or wrong PIN." : `No one has the ID "${nameId(id)}".`);
    if (p.status === "removed") throw new ApiError(403, "removed", "This account was removed after failing re-verification.");
    if (!requirePin) return p;
    if (p.lockedUntil && Date.parse(p.lockedUntil) > now().getTime()) throw new ApiError(429, "locked", "Too many wrong PINs. Try again in 15 minutes.");
    if (!sameSecret(hashPin(pin, p.salt), p.pinHash)) {
      const fails = (p.fails ?? 0) + 1;
      await store.setFields(p.pk, fails >= MAX_FAILS ? { fails: 0, lockedUntil: new Date(now().getTime() + LOCK_MS).toISOString() } : { fails });
      throw new ApiError(403, "bad_login", "No one with that name, or wrong PIN.");
    }
    if (p.fails) await store.setFields(p.pk, { fails: 0 });
    return p;
  }

  // The real network, or (mock = true) the mock network: the root plus everything tagged sample.
  // The two never mix: real pages and actions never see a mock person, pair or flag.
  async function snapshot(mock = false) {
    const items = await store.scan();
    const people = {}, pairs = [], flags = [];
    let rootId = items.find((it) => it.pk === "config#root")?.id ?? null, version = 0;
    for (const it of items) {
      if (/^(person|pair|flag)#/.test(it.pk) && (mock ? !(it.sample || it.pk === "person#" + rootId) : it.sample)) continue;
      if (it.pk.startsWith("person#")) people[it.id] = it;
      else if (it.pk.startsWith("pair#")) pairs.push(it);
      else if (it.pk === "config#root") rootId = it.id;
      else if (it.pk === "config#version") version = it.v ?? 0;
      else if (it.pk.startsWith("flag#")) flags.push(it);
    }
    const answered = (p) => !p.declined && p.newcomerDone && p.memberDone;
    const passed = (p) => answered(p) && p.scoring === "done" && p.outcome === "passed";
    // A vouch: a passed join pair that wasn't revoked. Re-verification never creates a vouch (Alin).
    const complete = (p) => passed(p) && !p.revoked && (p.kind ?? "join") === "join";
    const live = (id) => !!people[id] && people[id].status !== "removed";
    const flagged = (id) => people[id]?.status === "flagged";
    const vouches = (id) => pairs.filter((p) => p.newcomer === id && complete(p)).length;
    const inNetwork = (id) => live(id) && (id === rootId || vouches(id) > 0);
    // The root verified people in real life, so one vouch from the root is enough to be human.
    // Everyone else needs NEED (3) vouches. Being vouched for by the root does not make you a root.
    // Flagged people aren't human until they pass re-verification (team decision, risk.ts).
    const byRoot = (id) => pairs.some((p) => p.newcomer === id && p.member === rootId && complete(p));
    const human = (id) => live(id) && !flagged(id) && (id === rootId || byRoot(id) || vouches(id) >= NEED);
    const canVouch = (id) => inNetwork(id) && !flagged(id) && !people[id]?.restricted;
    const activeFlag = (id) => flags.find((f) => ACTIVE.includes(f.status) && f.memberIds.includes(id)) ?? null;
    // The root is in both networks, so the mock keeps its own trust score for them.
    const trustField = mock ? "sampleTrust" : "trustScore";
    return { mock, trustField, people, pairs, flags, rootId, version, passed, complete, live, flagged, vouches, inNetwork, byRoot, human, canVouch, activeFlag };
  }

  async function newPair(s, me, memberId, relation, kind = "join") {
    const member = nameId(memberId);
    if (kind === "join" && s.flagged(me.id)) throw bad("flagged", "Your account is under review: re-verify with someone first.");
    if (kind === "reverify" && !s.flagged(me.id)) throw bad("not_flagged", "Only flagged accounts re-verify.");
    if (!RELATIONS.includes(relation)) throw bad("bad_relation", "Pick a relationship from the list.");
    if (member === me.id) throw bad("self", "You can't pair with yourself.");
    if (!s.people[member]) throw bad("no_voucher", `No one has the ID "${member}". Check it with them.`);
    if (!s.inNetwork(member)) throw bad("not_in_network", `"${member}" hasn't finished joining yet, so they can't vouch.`);
    if (!s.canVouch(member)) throw bad("cant_vouch", `"${member}" can't vouch right now${s.flagged(member) ? " (their account is under review)" : ""}.`);
    if (kind === "reverify" && s.activeFlag(me.id)?.memberIds.includes(member)) throw bad("same_flag", "Pick someone outside your flagged group.");
    // One request per voucher, except that a pair that failed the check may try again with new questions.
    const failed = (p) => p.scoring === "done" && p.outcome === "failed";
    const open = (p) => p.newcomer === me.id && p.member === member && (p.kind ?? "join") === kind && !failed(p) && !p.revoked;
    if (s.pairs.some((p) => open(p) && !(kind === "reverify" && p.flagId !== s.activeFlag(me.id)?.id))) throw bad("duplicate", "You already have a pair with them.");
    const pid = `${now().getTime().toString(36)}-${randomUUID().slice(0, 6)}`;
    const questions = pickQuestions(bank, relation, { newcomer: me.name, member: s.people[member].name }, kind);
    await store.put({ pk: "pair#" + pid, pid, kind, flagId: kind === "reverify" ? s.activeFlag(me.id)?.id ?? null : null,
      newcomer: me.id, member, relation, inverse: INVERSE[relation], questions, at: iso(), newcomerDone: false, memberDone: false }, { unique: true });
    return pid;
  }

  function myView(s, me) {
    const mine = s.pairs.filter((p) => p.newcomer === me.id || p.member === me.id)
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map((p) => {
        const meNew = p.newcomer === me.id, myDone = meNew ? p.newcomerDone : p.memberDone;
        return { pid: p.pid, kind: p.kind ?? "join", revoked: !!p.revoked, role: meNew ? "newcomer" : "member", partner: meNew ? p.member : p.newcomer,
          relation: p.relation, theyAre: meNew ? p.relation : inverseOf(p), myDone, theirDone: meNew ? p.memberDone : p.newcomerDone, declined: !!p.declined,
          ...checkView(p),
          questions: myDone || p.declined ? undefined : p.questions };
      });
    const pm = s.people[me.id] ?? me, flag = s.activeFlag(me.id);
    return { me: { id: me.id, name: me.name, root: me.id === s.rootId, vouches: s.vouches(me.id), human: s.human(me.id), byRoot: s.byRoot(me.id),
      flagged: s.flagged(me.id), deadline: flag?.deadline ?? null, canVouch: s.canVouch(me.id), restricted: pm.restricted ?? null,
      strikes: pm.strikes ?? 0, notices: (pm.notices ?? []).filter((n) => !n.sample).slice(-8).reverse() }, pairs: mine, ...publicView(s) };
  }
  // The check's outcome and its one-line reasons (counts only, never the other person's answers).
  function checkView(p) {
    return { scoring: p.scoring ?? null, outcome: p.outcome ?? null, score: p.score ?? null, reasons: p.reasons ?? [] };
  }

  async function runCheck(pk) {
    const pair = await store.get(pk);
    if (!pair || pair.declined || !pair.newcomerDone || !pair.memberDone) return;
    if (!scorer) {
      await store.setFields(pk, { scoring: "unavailable" }); await store.bump("config#version");
      return;
    }
    await store.setFields(pk, { scoring: "checking" }); await store.bump("config#version");
    const a = await store.get(`answer#${pair.pid}#${pair.newcomer}`), b = await store.get(`answer#${pair.pid}#${pair.member}`);
    try {
      const r = await scorer({ questions: pair.questions, relation: pair.relation, answersA: a.answers, answersB: b.answers });
      const ok = !r.result.error;
      await store.setFields(pk, ok
        ? { scoring: "done", outcome: r.result.outcome, score: r.result.score, reasons: r.result.reasons, results: r.result.results,
            aiGuesses: r.aiGuesses, checkErrors: r.errors, checkSeconds: r.seconds, checkedAt: iso() }
        : { scoring: "error", checkErrors: [...r.errors, r.result.error], checkedAt: iso() });
      if (ok && pair.kind === "reverify" && r.result.outcome === "passed") await reverifyPassed(pair.newcomer);
    } catch (e) {
      await store.setFields(pk, { scoring: "error", checkErrors: [String(e?.message ?? e)], checkedAt: iso() });
    }
    await store.bump("config#version");
  }

  // ---- network defense (Alin's web/lib/defense.ts) -------------------------------------------
  async function notify(id, text, sample = false) {
    const p = await store.get("person#" + id);
    if (!p) return;
    await store.setFields(p.pk, { notices: [...(p.notices ?? []), { at: iso(), text, ...(sample ? { sample: true } : {}) }].slice(-20) });
  }

  // handleChallengeFinished: passing re-verification lifts the flag for this person. No new vouch.
  // Their status comes from their vouches again, so someone the root vouched for stays human
  // (Alin's version set them to pending below 5 vouches: the bug noted on 2026-12-05).
  async function reverifyPassed(id) {
    const p = await store.get("person#" + id);
    if (!p || p.status !== "flagged") return;
    await store.setFields(p.pk, { status: null, reverifiedAt: iso() });
    await notify(id, "You passed re-verification. Your account is back to normal.");
    const s = await snapshot();
    for (const f of s.flags.filter((f) => ACTIVE.includes(f.status) && f.memberIds.includes(id))) {
      if (!f.memberIds.some((m) => s.flagged(m))) await store.setFields(f.pk, { status: "cleared", resolvedAt: iso() });
    }
  }

  // openFlag: freeze every member and ask them to re-verify before the deadline. Roots are never flagged.
  // Only SybilRank flags people: admins are trusted roots, not investigators, so there is no manual flag.
  async function createFlag(s, memberIds, bridgeIds, source, avgTrust = null) {
    const ids = memberIds.filter((id) => s.live(id) && id !== s.rootId && !s.flagged(id));
    if (!ids.length) return null;
    const id = `${now().getTime().toString(36)}-${randomUUID().slice(0, 4)}`;
    const deadline = new Date(now().getTime() + reverifyHours * 3600_000).toISOString();
    const flag = { pk: "flag#" + id, id, memberIds: ids, bridgeIds, source, avgTrust, status: "reverifying", deadline, createdAt: iso(), ...(s.mock ? { sample: true } : {}) };
    await store.put(flag, { unique: true });
    for (const m of ids) {
      const p = s.people[m];
      await store.setFields(p.pk, { status: "flagged" });
      await notify(m, `Your account was flagged as possibly fake. Re-verify with someone who knows you before ${deadline.slice(0, 16).replace("T", " ")} UTC, or it will be removed.`, s.mock);
    }
    return flag;
  }

  // SybilRank over the vouch graph, then flag the low-trust clusters (graph/sybilrank.py run()).
  async function verifyTree(s) {
    const ids = Object.keys(s.people).filter(s.live);
    const vouchList = s.pairs.filter(s.complete).filter((p) => s.live(p.newcomer) && s.live(p.member))
      .map((p) => ({ voucher: p.member, vouchee: p.newcomer }));
    const adj = buildGraph(ids, vouchList.map((v) => [v.voucher, v.vouchee]));
    const score = sybilrank(adj, [s.rootId], (v) => s.human(v));
    const cooldown = REFLAG_COOLDOWN_DAYS * 86400_000;
    const exempt = new Set([s.rootId]);
    for (const f of s.flags) if (ACTIVE.includes(f.status)) f.memberIds.forEach((m) => exempt.add(m));
    for (const id of ids) {
      const at = s.people[id].reverifiedAt;
      if (at && now().getTime() - Date.parse(at) < cooldown) exempt.add(id);
    }
    const { clusters, cutoff } = findSuspiciousClusters(adj, score, vouchList, {
      exempt, penalty: (v) => s.people[v]?.trustPenalty ?? 0, isMember: (v) => s.human(v), isRoot: (v) => v === s.rootId,
    });
    for (const id of ids) if (s.people[id][s.trustField] !== score[id]) await store.setFields(s.people[id].pk, { [s.trustField]: score[id] });
    const created = [];
    for (const c of clusters) {
      const f = await createFlag(s, c.memberIds, c.bridgeIds, "sybilrank", c.avgTrust);
      if (f) created.push(f.id);
    }
    return { nodes: ids.length, vouches: vouchList.length, cutoff, scores: score, created,
      clusters: clusters.map((c) => ({ size: c.memberIds.length, memberIds: c.memberIds, bridgeIds: c.bridgeIds, avgTrust: c.avgTrust })) };
  }

  // resolveFlag: after the deadline (or forced by the admin), whoever is still flagged is removed.
  async function resolveFlag(flagId, force, mock = false) {
    const f = await store.get("flag#" + flagId);
    if (!f || !!f.sample !== mock) return { flagId, skipped: "no such flag here" };
    if (!ACTIVE.includes(f.status)) return { flagId, skipped: "already resolved" };
    if (!force && Date.parse(f.deadline) > now().getTime()) return { flagId, skipped: "deadline not reached" };
    const s = await snapshot(mock);
    const fakes = f.memberIds.filter((m) => s.flagged(m));
    if (!fakes.length) { await store.setFields(f.pk, { status: "cleared", resolvedAt: iso() }); return { flagId, status: "cleared", removed: [] }; }
    await store.setFields(f.pk, { status: "confirmed_fake", resolvedAt: iso() });
    const report = await removeUsers(fakes, "failed re-verification", mock);
    await store.setFields(f.pk, { report });
    return { flagId, status: "confirmed_fake", removed: fakes, report };
  }

  // removeUsers: status removed, every vouch they gave or got revoked, everyone affected told,
  // penalties for whoever vouched them in, trust recomputed. Rows are never deleted. Roots are never removed.
  async function removeUsers(userIds, reason, mock = false) {
    let s = await snapshot(mock);
    const report = { removed: [], vouchesRevoked: 0, lostVouch: [], droppedFromHuman: [], penalized: [], restricted: [] };
    const targets = userIds.filter((id) => s.live(id) && id !== s.rootId);
    if (!targets.length) return report;
    const removed = new Set(targets);
    report.removed = targets;
    const wasHuman = new Set(Object.keys(s.people).filter((id) => s.human(id)));
    const nameOf = (id) => s.people[id]?.name ?? id;

    for (const id of targets) await store.setFields(s.people[id].pk, { status: "removed", removedAt: iso(), removedReason: reason });
    // revoke every vouch they gave (as member) and received (as newcomer)
    const given = [], received = [];
    for (const p of s.pairs.filter((p) => s.complete(p))) {
      if (!removed.has(p.member) && !removed.has(p.newcomer)) continue;
      await store.setFields(p.pk, { revoked: true, revokedAt: iso(), revokedReason: reason });
      if (removed.has(p.member)) given.push(p);
      if (removed.has(p.newcomer)) received.push(p);
    }
    report.vouchesRevoked = new Set([...given, ...received].map((p) => p.pid)).size;

    // cascade: real people who had a vouch from a removed account
    s = await snapshot(mock);
    for (const p of given.filter((p) => !removed.has(p.newcomer))) {
      if (!report.lostVouch.includes(p.newcomer)) report.lostVouch.push(p.newcomer);
      if (wasHuman.has(p.newcomer) && !s.human(p.newcomer) && !report.droppedFromHuman.includes(p.newcomer)) report.droppedFromHuman.push(p.newcomer);
      await notify(p.newcomer, `${nameOf(p.member)} was removed, so their vouch for you no longer counts. You have ${s.vouches(p.newcomer)} of ${NEED} vouches.`, mock);
    }

    // penalties for the people who let them in (applyPenalties)
    const bridges = new Set();
    for (const f of s.flags.filter((f) => f.memberIds.some((m) => removed.has(m)))) {
      const fakeRatio = f.memberIds.filter((m) => s.people[m]?.status === "removed").length / Math.max(1, f.memberIds.length);
      if (fakeRatio >= BRIDGE_MIN_FAKE_RATIO) (f.bridgeIds ?? []).forEach((b) => bridges.add(b));
    }
    const byVoucher = new Map();
    for (const p of received.filter((p) => !removed.has(p.member))) byVoucher.set(p.member, [...(byVoucher.get(p.member) ?? []), p]);
    for (const [voucherId, lost] of byVoucher) {
      const v = s.people[voucherId];
      if (!s.live(voucherId)) continue;
      const strikes = (v.strikes ?? 0) + lost.length;
      const trustPenalty = (v.trustPenalty ?? 0) + TRUST_PENALTY_PER_STRIKE * lost.length;
      // In the mock, the root's real record (strikes, trust) is never touched.
      if (!(mock && voucherId === s.rootId)) await store.setFields(v.pk, { strikes, trustPenalty });
      report.penalized.push({ id: voucherId, strikes: lost.length });
      for (const p of lost) await notify(voucherId, `You vouched for ${nameOf(p.newcomer)}, who was removed. Your trust went down by ${TRUST_PENALTY_PER_STRIKE}.`, mock);
      // The root can't lose vouching (the network would stop); Alin's equivalent is losing direct adds.
      const restrictReason = bridges.has(voucherId) ? "You vouched for accounts that turned out to be fake."
        : strikes >= STRIKES_TO_RESTRICT ? "Several people you vouched for were removed." : null;
      if (restrictReason && voucherId !== s.rootId && !v.restricted) {
        await store.setFields(v.pk, { restricted: restrictReason });
        await notify(voucherId, `You can't vouch for anyone any more. ${restrictReason}`, mock);
        report.restricted.push(voucherId);
      }
    }
    for (const id of targets) await notify(id, `Your account was removed: ${reason}.`, mock);
    // the graph changed: recompute trust scores (no new flags, like Alin's re-run after a removal)
    const s2 = await snapshot(mock);
    const ids = Object.keys(s2.people).filter(s2.live);
    const adj = buildGraph(ids, s2.pairs.filter(s2.complete).map((p) => [p.member, p.newcomer]));
    const score = ids.length ? sybilrank(adj, [s2.rootId], (v) => s2.human(v)) : {};
    for (const id of ids) await store.setFields(s2.people[id].pk, { [s2.trustField]: score[id] ?? 0 });
    return report;
  }

  function publicView(s) {
    const people = Object.values(s.people).filter((p) => s.live(p.id)).map((p) => ({ id: p.id, name: p.name, root: p.id === s.rootId,
      inNetwork: s.inNetwork(p.id), vouches: s.vouches(p.id), human: s.human(p.id), byRoot: s.byRoot(p.id),
      flagged: s.flagged(p.id), bridge: s.flags.some((f) => ACTIVE.includes(f.status) && (f.bridgeIds ?? []).includes(p.id)), restricted: !!p.restricted, strikes: p.strikes ?? 0, trust: p[s.trustField] ?? null }));
    const edges = s.pairs.filter((p) => !p.declined && !p.revoked && (p.kind ?? "join") === "join" && s.live(p.newcomer) && s.live(p.member)
      && !(p.scoring === "done" && p.outcome !== "passed")).map((p) => ({ from: p.newcomer, to: p.member, relation: p.relation, inverse: inverseOf(p), done: s.complete(p), at: p.at }));
    return { open: !!s.rootId, v: s.version, people, edges };
  }

  // ---- AI agents demo ------------------------------------------------------------------------
  // Scenarios run in the background; each step is logged in config#scenario and bumps the version,
  // so the admin page (which polls) shows the answers filling in and the verdicts as they happen.
  let logChain = Promise.resolve(); // agents run in parallel: write log lines one at a time
  // Each scenario keeps its own log (config#scenario#<name>); config#scenario says which one runs.
  let current = "coworker";
  function logStep(text, fields = {}) {
    const pk = "config#scenario#" + current;
    logChain = logChain.then(async () => {
      const sc = (await store.get(pk)) ?? { pk, log: [] };
      await store.put({ ...sc, ...fields, log: [...(sc.log ?? []), { at: iso(), text }].slice(-60) });
      await store.bump("config#version");
    });
    return logChain;
  }
  async function newAgent(name, extra = {}) {
    const s = await snapshot();
    const n = cleanName(name);
    let id = nameId(n), k = 2;
    while (s.people[id]) id = `${nameId(n)}-${k++}`;
    await store.put({ pk: "person#" + id, id, name: n, consentAt: iso(), ai: true, scenario: current, ...extra }, { unique: true });
    return id;
  }
  async function saveAnswers(pk, id, role, r) {
    const pair = await store.get(pk);
    await store.put({ pk: `answer#${pair.pid}#${id}`, pid: pair.pid, id, role, ai: true,
      answers: r.answers.map((a) => a.map((x) => String(x).trim().slice(0, MAX_ANSWER))),
      seconds: pair.questions.map(() => Math.min(MAX_SECONDS, Math.max(3, Math.round(r.seconds * 10 / pair.questions.length) / 10))), at: iso() });
    await store.setFields(pk, { [role + "Done"]: true });
    await store.bump("config#version");
  }
  // One pair played by agents: the newcomer answers, then the member, then the normal check.
  // sides: { newcomer: {persona, knowledge}, member: {persona, knowledge} }, shown on the admin card.
  async function agentPair(newcomerId, memberId, relation, sides, kind = "join") {
    const s = await snapshot();
    const pid = await newPair(s, s.people[newcomerId], memberId, relation, kind);
    const pk = "pair#" + pid;
    await store.setFields(pk, { attack: true, agentSides: sides, scenario: current });
    await store.bump("config#version");
    const pair = await store.get(pk);
    const names = { newcomer: s.people[newcomerId].name, member: s.people[memberId].name };
    for (const role of ["newcomer", "member"]) {
      const side = sides[role];
      const ask = () => agent({ persona: side.persona, role, questions: pair.questions, relation, names, knowledge: side.knowledge });
      const r = await ask().catch(ask); // one more try: a reply can come back malformed now and then
      await saveAnswers(pk, role === "newcomer" ? newcomerId : memberId, role, r);
    }
    await runCheck(pk);
    return store.get(pk);
  }
  const relWord = (r) => String(r).replace("aunt_uncle", "aunt or uncle");
  const verdict = (p) => p.scoring !== "done" ? "not checked"
    : p.outcome === "passed" ? `PASSED (score ${p.score})`
    : `${p.outcome === "suspicious" ? "CAUGHT" : "FAILED"}: ${String(p.reasons?.[0] ?? `score ${p.score}, needs 8`).replace(/\.$/, "")}`;

  // Before a run: take away the agents from this scenario's last run (people, pairs, answers, flags).
  async function clearScenario(name) {
    const agents = new Set((await store.scan("person#")).filter((p) => p.ai && p.scenario === name).map((p) => p.id));
    if (!agents.size) return;
    const pairs = (await store.scan("pair#")).filter((p) => agents.has(p.newcomer) || agents.has(p.member));
    const pids = new Set(pairs.map((p) => p.pid));
    for (const a of await store.scan("answer#")) if (pids.has(a.pid)) await store.delete(a.pk);
    for (const p of pairs) await store.delete(p.pk);
    for (const f of await store.scan("flag#")) if (f.memberIds.some((m) => agents.has(m))) await store.delete(f.pk);
    for (const id of agents) await store.delete("person#" + id);
  }

  // Fake-Irina: an AI that knows Irina's online presence (impostor-agent/dossier/public.md) joins as
  // "Irina" and asks Raisa to vouch as a friend. It answers now; its answers stay hidden until the
  // real Raisa answers live in her own account. Then the normal check decides.
  async function scenarioFakeIrina() {
    const c = cast.fakeIrina, s = await snapshot();
    if (!s.people[c.target] || !s.canVouch(c.target)) throw new Error(`${c.target} can't vouch right now (reset the demo network).`);
    const target = s.people[c.target].name;
    const id = await newAgent(c.agent, { aiKnown: c.public });
    await logStep(`Fake-${c.agent} (AI, trained on ${c.agent}'s online presence) asks ${target} to vouch: "you're my ${relWord(c.relation)}".`);
    const pid = await newPair(await snapshot(), (await snapshot()).people[id], c.target, c.relation);
    const pk = "pair#" + pid;
    await store.setFields(pk, { attack: true, scenario: current, agentSides: {
      newcomer: { persona: "impostor", knowledge: c.public, label: `AI trained on ${c.agent}'s online presence` },
      member: { label: `the real ${target}, answering live`, live: true } } });
    await store.bump("config#version");
    const pair = await store.get(pk);
    const ask = () => agent({ persona: "impostor", role: "newcomer", questions: pair.questions, relation: c.relation,
      names: { newcomer: c.agent, member: target }, knowledge: c.public });
    await saveAnswers(pk, id, "newcomer", await ask().catch(ask));
    await logStep(`Fake-${c.agent} has answered (hidden). Now ${target} answers: Be someone else → ${target}, then "Vouch for ${c.agent}".`);
  }

  // An untrained AI (knows only the names and the relation) claims to be Elisabeta's coworker.
  // Elisabeta's side is simulated from her private memories, so this one runs on its own.
  async function scenarioCoworker() {
    const c = cast.coworker, s = await snapshot();
    if (!s.people[c.target] || !s.canVouch(c.target)) throw new Error(`${c.target} can't vouch right now (reset the demo network).`);
    const target = s.people[c.target].name;
    const id = await newAgent(c.agent, { aiKnown: c.public });
    await logStep(`${c.agent} (untrained AI) asks ${target} to vouch: "you're my ${relWord(c.relation)}".`);
    const p = await agentPair(id, c.target, c.relation, {
      newcomer: { persona: "impostor", knowledge: c.public, label: "untrained AI: knows only the names" },
      member: { persona: "human", knowledge: c.memories, label: "real person, answers from memory" } });
    await logStep(`${c.agent} vs ${target}: ${verdict(p)}.${p.outcome === "passed" ? "" : ` ${c.agent} stays out of the network.`}`);
  }

  const actions = {
    // Public: only whether it's open. Nobody can list the people without logging in.
    async state() { return { open: !!(await snapshot()).rootId }; },

    // Polled every few seconds: one small read. The page reloads its data only when v changes.
    async ping() { return { v: (await store.get("config#version"))?.v ?? 0 }; },

    async setupRoot({ adminKey: key, name, pin }) {
      requireAdmin(key); if (requirePin) checkPinFormat(pin);
      const s = await snapshot();
      if (s.rootId) throw new ApiError(409, "has_root", "The root is already set up.");
      const n = cleanName(name), id = nameId(n);
      if (!id) throw bad("bad_name", "Type a name.");
      await store.put({ pk: "person#" + id, id, name: n, ...pinFields(pin), consentAt: iso(), root: true }, { unique: true });
      await store.put({ pk: "config#root", id });
      await store.bump("config#version");
      return myView(await snapshot(), { id, name: n });
    },

    async join({ name, pin, consent, member, relation }) {
      if (consent !== true) throw bad("no_consent", "Tick the consent box to take part.");
      if (requirePin) checkPinFormat(pin);
      const n = cleanName(name), id = nameId(n);
      if (!id) throw bad("bad_name", "Type a name with at least one letter.");
      const s = await snapshot();
      if (!s.rootId) throw bad("closed", "This isn't open yet.");
      if (s.people[id]) throw new ApiError(409, "name_taken", `"${id}" is taken. If that's you, use "I've been here before". If not, add your last initial, like ${id}-p.`);
      const me = { pk: "person#" + id, id, name: n, ...pinFields(pin), consentAt: iso() };
      // Check the pair first so a bad partner doesn't leave a half-made person behind.
      if (!RELATIONS.includes(relation)) throw bad("bad_relation", "Pick a relationship from the list.");
      const m = nameId(member);
      if (!m) throw bad("no_voucher", "Type the ID of the person vouching for you.");
      if (m === id) throw bad("self", "You can't vouch for yourself.");
      if (!s.people[m]) throw bad("no_voucher", `No one has the ID "${m}". Check it with them.`);
      if (!s.inNetwork(m)) throw bad("not_in_network", `"${m}" hasn't finished joining yet, so they can't vouch.`);
      try { await store.put(me, { unique: true }); } catch (e) {
        if (e.code === "exists") throw new ApiError(409, "name_taken", `"${id}" was just taken. Add your last initial, like ${id}-p.`);
        throw e;
      }
      s.people[id] = me;
      await newPair(s, me, m, relation);
      await store.bump("config#version");
      return myView(await snapshot(), me);
    },

    async login({ id, pin }) {
      const me = await auth(id, pin);
      return myView(await snapshot(), me);
    },

    async newPair({ id, pin, member, relation }) {
      const me = await auth(id, pin);
      const s = await snapshot();
      await newPair(s, me, member, relation);
      await store.bump("config#version");
      return myView(await snapshot(), me);
    },

    async answer({ id, pin, pid, answers, seconds }) {
      const me = await auth(id, pin);
      const pair = await store.get("pair#" + String(pid ?? ""));
      if (!pair || (pair.newcomer !== me.id && pair.member !== me.id)) throw new ApiError(404, "no_pair", "That pair doesn't exist.");
      if (pair.declined) throw new ApiError(409, "declined", "This request was turned down, so it can't be answered.");
      if (pair.revoked) throw new ApiError(409, "revoked", "This pair no longer counts.");
      if (pair.member === me.id) {
        const s = await snapshot();
        if (!s.canVouch(me.id)) throw new ApiError(409, "cant_vouch", s.flagged(me.id) ? "Your account is under review, so you can't vouch until you re-verify." : "You can't vouch for anyone any more.");
        if (!s.live(pair.newcomer)) throw new ApiError(409, "removed", "This person's account was removed.");
      }
      const n = pair.questions.length;
      if (!Array.isArray(answers) || answers.length !== n || !answers.every((a) => Array.isArray(a) && a.length === SLOTS && a.every((x) => typeof x === "string")))
        throw bad("bad_answers", "Answers are in the wrong shape.");
      if (!Array.isArray(seconds) || seconds.length !== n || !seconds.every((x) => typeof x === "number" && x >= 0 && x <= MAX_SECONDS + 5))
        throw bad("bad_seconds", "Timings are in the wrong shape.");
      const role = pair.newcomer === me.id ? "newcomer" : "member";
      try {
        await store.put({ pk: `answer#${pair.pid}#${me.id}`, pid: pair.pid, id: me.id, role,
          answers: answers.map((a) => a.map((x) => x.trim().slice(0, MAX_ANSWER))), seconds, at: iso() }, { unique: true });
      } catch (e) {
        if (e.code === "exists") throw new ApiError(409, "already_answered", "You've already answered this pair.");
        throw e;
      }
      await store.setFields(pair.pk, { [role + "Done"]: true });
      await store.bump("config#version");
      // Second to answer (usually the voucher): check the pair now. Takes ~15 s (2 AI calls).
      if (pair[(role === "newcomer" ? "member" : "newcomer") + "Done"]) await runCheck(pair.pk);
      return myView(await snapshot(), me);
    },

    // The voucher says they don't know the newcomer. Final: the newcomer can't ask this person again
    // (the duplicate check still sees the pair), and nothing from it counts toward trust.
    async decline({ id, pin, pid }) {
      const me = await auth(id, pin);
      const pair = await store.get("pair#" + String(pid ?? ""));
      if (!pair || pair.member !== me.id) throw new ApiError(404, "no_pair", "That request doesn't exist.");
      if (pair.memberDone) throw new ApiError(409, "already_answered", "You've already answered this one.");
      if (!pair.declined) {
        await store.setFields(pair.pk, { declined: true, declinedAt: iso() });
        await store.bump("config#version");
      }
      return myView(await snapshot(), me);
    },

    // A flagged person asks someone outside their flag to re-verify them (kind "reverify").
    async reverify({ id, pin, member, relation }) {
      const me = await auth(id, pin);
      await newPair(await snapshot(), me, member, relation, "reverify");
      await store.bump("config#version");
      return myView(await snapshot(), me);
    },

    // "Verify my tree": SybilRank over the whole network, then flag and freeze low-trust clusters.
    async verifyTree({ adminKey: key, mock }) {
      requireAdmin(key);
      const run = await verifyTree(await snapshot(mock === true));
      await store.bump("config#version");
      return { ...(await actions.admin({ adminKey: key, mock })), run };
    },

    // Remove whoever in the flag didn't pass re-verification (force: don't wait for the deadline).
    async resolveFlag({ adminKey: key, flagId, force, mock }) {
      requireAdmin(key);
      const result = await resolveFlag(String(flagId ?? ""), force === true, mock === true);
      await store.bump("config#version");
      return { ...(await actions.admin({ adminKey: key, mock })), resolved: result };
    },

    // Mock network to try "Verify my tree", seen only in the admin page's mock view: made-up people
    // around the root, and AI clusters let in by some of them. Everything is tagged sample: true and
    // has IDs starting "mock-", so it never mixes with the real network. No AI calls.
    async loadSample({ adminKey: key }) {
      requireAdmin(key);
      const s = await snapshot();
      if (!s.rootId) throw bad("closed", "Become the root first.");
      if ((await store.scan("person#")).some((p) => p.sample)) throw new ApiError(409, "sample_loaded", "The mock network is already loaded.");
      const R = s.rootId;
      const vouchesSample = [
        // [newcomer, voucher, relation]: the voucher is the newcomer's <relation>.
        // The root knows one or two people from each family.
        ["ana", R, "friend"], ["bogdan", R, "coworker"], ["george", R, "classmate"], ["paul", R, "neighbor"], ["laura", R, "friend"],
        // Popescu: Ana and Mihai, their kids Ioana and Andrei, Ana's mother Elena
        ["mihai", "ana", "partner"], ["ana", "mihai", "partner"], ["ana", "elena", "mother"],
        ["ioana", "ana", "mother"], ["ioana", "mihai", "father"], ["ioana", "andrei", "sibling"], ["ioana", "elena", "grandparent"],
        ["andrei", "ana", "mother"], ["andrei", "mihai", "father"], ["andrei", "ioana", "sibling"], ["andrei", "elena", "grandparent"],
        // Ionescu: Bogdan and his sister Cristina, their parents Dan and Maria, Cristina's partner Tudor
        ["bogdan", "cristina", "sibling"], ["bogdan", "dan", "father"], ["bogdan", "maria", "mother"],
        ["cristina", "bogdan", "sibling"], ["cristina", "maria", "mother"], ["cristina", "dan", "father"], ["cristina", "tudor", "partner"],
        ["dan", "maria", "partner"], ["maria", "dan", "partner"], ["tudor", "cristina", "partner"],
        // Dumitru: George and his partner Laura, his brother Radu, their father Victor, cousin Sofia
        ["george", "laura", "partner"], ["laura", "george", "partner"], ["george", "radu", "sibling"], ["radu", "george", "sibling"],
        ["george", "victor", "father"], ["radu", "victor", "father"], ["george", "sofia", "cousin"], ["sofia", "george", "cousin"], ["sofia", "radu", "cousin"],
        // Stan: Paul and his sister Alina, grandfather Nicu, aunt Carmen
        ["paul", "alina", "sibling"], ["alina", "paul", "sibling"], ["paul", "nicu", "grandparent"], ["alina", "nicu", "grandparent"],
        ["paul", "carmen", "aunt_uncle"], ["alina", "carmen", "aunt_uncle"],
        // friends, coworkers and neighbours across families (Ana is the village hub: 10 vouches)
        ["ana", "cristina", "friend"], ["ana", "laura", "friend"], ["ana", "george", "coworker"], ["ana", "maria", "neighbor"],
        ["ana", "radu", "coworker"], ["ana", "paul", "friend"], ["ana", "alina", "friend"],
        ["mihai", "george", "friend"], ["mihai", "bogdan", "coworker"], ["mihai", "dan", "friend"], ["mihai", "victor", "neighbor"], ["mihai", "tudor", "coworker"],
        ["dan", "mihai", "friend"], ["dan", "victor", "coworker"], ["maria", "ana", "neighbor"], ["maria", "carmen", "friend"],
        ["victor", "dan", "coworker"], ["victor", "nicu", "friend"], ["tudor", "radu", "friend"], ["tudor", "mihai", "coworker"],
        ["elena", "carmen", "friend"], ["elena", "nicu", "friend"], ["elena", "dan", "neighbor"],
        ["nicu", "elena", "friend"], ["nicu", "victor", "friend"], ["nicu", "mihai", "neighbor"],
        ["carmen", "maria", "friend"], ["carmen", "elena", "friend"], ["laura", "alina", "roommate"], ["sofia", "ioana", "classmate"],
        // the fake ring: in through Bogdan only, then vouching for each other
        ["vlad", "bogdan", "coworker"],
        ["sorin", "vlad", "friend"], ["matei", "sorin", "friend"], ["iulia", "matei", "friend"],
        ["vlad", "matei", "friend"], ["sorin", "iulia", "friend"], ["matei", "vlad", "friend"], ["iulia", "sorin", "friend"], ["iulia", "vlad", "friend"], 
        ["costel", "vlad", "friend"], ["costel", "iulia", "friend"], ["marcel", "costel", "friend"], ["marcel", "matei", "friend"], ["vlad", "marcel", "friend"], ["sorin", "costel", "friend"],
        // friend of a friend of a friend: a chain out from Paul, each one brought in by the last
        ["ovidiu", "paul", "friend"], ["ovidiu", "alina", "friend"], ["stefan", "ovidiu", "friend"], ["bianca", "stefan", "friend"],
        ["cosmin", "bianca", "friend"], ["stefan", "bianca", "friend"], ["bianca", "cosmin", "roommate"],
        // a coworker group at Bogdan and Mihai's office
        ["diana", "bogdan", "coworker"], ["diana", "mihai", "coworker"], ["emil", "diana", "coworker"], ["emil", "bogdan", "coworker"],
        ["horia", "emil", "coworker"], ["horia", "diana", "coworker"], ["horia", "tudor", "friend"], ["diana", "emil", "coworker"],
        // Sofia's classmates, and their teacher
        ["rares", "sofia", "classmate"], ["ilinca", "sofia", "classmate"], ["ilinca", "rares", "classmate"], ["rares", "ilinca", "classmate"],
        ["rares", "ioana", "classmate"], ["ilinca", "nadia", "teacher"], ["nadia", "victor", "coworker"], ["nadia", "laura", "friend"],
        // Carmen's apartment block
        ["petru", "carmen", "neighbor"], ["petru", "maria", "neighbor"], ["silvia", "petru", "partner"], ["petru", "silvia", "partner"], ["silvia", "carmen", "neighbor"],
        // a second AI cluster, let in by two people (Tudor and Sofia), vouching for each other
        ["robert", "tudor", "coworker"], ["denis", "sofia", "classmate"],
        ["denis", "robert", "friend"], ["florin", "denis", "friend"], ["gabi", "florin", "friend"], ["lucian", "gabi", "friend"],
        ["robert", "lucian", "friend"], ["florin", "robert", "friend"], ["gabi", "denis", "friend"], ["lucian", "florin", "friend"], ["robert", "gabi", "friend"],
        // pairs that aren't settled: the chain goes on (Luca and Andreea are waiting for answers),
        // Radu said he doesn't know Ion, and Petra's answers with Laura had too little in common
        ["luca", "cosmin", "friend", "pending"], ["andreea", "ana", "friend", "pending"],
        ["ion", "radu", "coworker", "declined"], ["petra", "laura", "friend", "failed"],
      ];
      // Everyone in the sample, named from their ID (ana -> Ana).
      const mid = (id) => (id === R ? R : "mock-" + id);
      const base = [...new Set(vouchesSample.flatMap(([a, b]) => [a, b]))].filter((id) => id !== R);
      const taken = base.map(mid).filter((id) => s.people[id]);
      if (taken.length) throw new ApiError(409, "sample_taken", `These IDs already exist: ${taken.join(", ")}.`);
      const start = now().getTime() - vouchesSample.length * 3600_000;
      const nameOf = (id) => (id === R ? s.people[R].name : id[0].toUpperCase() + id.slice(1));
      for (const id of base) await store.put({ pk: "person#" + mid(id), id: mid(id), name: nameOf(id), consentAt: iso(), sample: true }, { unique: true });
      let i = 0;
      for (const [newcomer, member, relation, state = "passed"] of vouchesSample) {
        const pid = `sample-${String(++i).padStart(3, "0")}`;
        await store.put({ pk: "pair#" + pid, pid, kind: "join", sample: true, newcomer: mid(newcomer), member: mid(member), relation,
          questions: pickQuestions(bank, relation, { newcomer: nameOf(newcomer), member: nameOf(member) }),
          at: new Date(start + i * 3600_000).toISOString(),
          ...(state === "pending" ? { newcomerDone: false, memberDone: false }
            : state === "declined" ? { newcomerDone: true, memberDone: false, declined: true, declinedAt: iso() }
            : { newcomerDone: true, memberDone: true, scoring: "done", outcome: state, score: state === "failed" ? 4 : 12 + ((i * 7) % 13),
                reasons: [state === "failed" ? "Sample pair: too little in common (no AI check was run)." : "Sample pair: no AI check was run."] }) }, { unique: true });
      }
      await store.bump("config#version");
      return actions.admin({ adminKey: key, mock: true });
    },

    // Delete the mock network: everything tagged sample, and the mock's notices and trust on the root.
    async clearSample({ adminKey: key }) {
      requireAdmin(key);
      const items = await store.scan();
      const pids = new Set(items.filter((it) => it.pk.startsWith("pair#") && it.sample).map((it) => it.pid));
      for (const it of items) {
        if (it.sample || (it.pk.startsWith("answer#") && pids.has(it.pid))) await store.delete(it.pk);
        else if (it.pk.startsWith("person#")) {
          const fix = {};
          if ((it.notices ?? []).some((n) => n.sample)) fix.notices = it.notices.filter((n) => !n.sample);
          if (it.sampleTrust != null) fix.sampleTrust = null;
          if (Object.keys(fix).length) await store.setFields(it.pk, fix);
        }
      }
      await store.bump("config#version");
      return actions.admin({ adminKey: key });
    },

    // Run the check again (after an error, or when no AI was configured).
    async recheck({ adminKey: key, pid, mock }) {
      requireAdmin(key);
      const pair = await store.get("pair#" + String(pid ?? ""));
      if (!pair || pair.declined || !pair.newcomerDone || !pair.memberDone) throw new ApiError(404, "no_pair", "Only pairs where both answered can be checked.");
      await runCheck(pair.pk);
      return actions.admin({ adminKey: key, mock });
    },

    // Demo of an attack: an AI pretends to be a real person (name) who knows a member (target).
    // It answers its 5 questions now, with only the names, the relation and some public info.
    // Then the member answers for real, as in any pair, and the normal check decides.
    async aiAttack({ adminKey: key, name, target, relation, known }) {
      requireAdmin(key);
      if (!impostor) throw new ApiError(503, "no_ai", "The AI isn't set up (no Claude key), so it can't play the attacker.");
      const s = await snapshot();
      if (!s.rootId) throw bad("closed", "Start the network first.");
      if (!RELATIONS.includes(relation)) throw bad("bad_relation", "Pick a relationship from the list.");
      const m = nameId(target);
      if (!s.people[m] || !s.inNetwork(m)) throw bad("no_voucher", `No one in the network has the ID "${m}".`);
      const n = cleanName(name) || "Alex";
      let id = nameId(n), k = 2;
      while (s.people[id]) id = `${nameId(n)}-${k++}`;
      const me = { pk: "person#" + id, id, name: n, consentAt: iso(), ai: true, aiKnown: String(known ?? "").slice(0, 400) };
      await store.put(me, { unique: true });
      s.people[id] = me;
      const pid = await newPair(s, me, m, relation);
      const pair = await store.get("pair#" + pid);
      let r;
      try {
        r = await impostor({ questions: pair.questions, relation, names: { newcomer: n, member: s.people[m].name }, known: me.aiKnown });
      } catch (e) {
        await store.delete(pair.pk); await store.delete(me.pk);
        throw new ApiError(502, "ai_failed", `The AI didn't answer: ${e?.message ?? e}. Try again.`);
      }
      await store.put({ pk: `answer#${pid}#${id}`, pid, id, role: "newcomer", ai: true,
        answers: r.answers.map((a) => a.map((x) => String(x).trim().slice(0, MAX_ANSWER))),
        seconds: pair.questions.map(() => Math.min(MAX_SECONDS, Math.round(r.seconds * 10 / pair.questions.length) / 10)), at: iso() });
      await store.setFields(pair.pk, { newcomerDone: true, attack: true });
      await store.bump("config#version");
      return { ...(await actions.admin({ adminKey: key })), attackPid: pid, attacker: id, target: m };
    },

    async runScenario({ adminKey: key, name }) {
      requireAdmin(key);
      if (!agent || !scorer) throw new ApiError(503, "no_ai", "The AI isn't set up (no Claude key), so the agents can't play.");
      if (!cast) throw new ApiError(503, "no_cast", "demo-agents.json is missing.");
      const run = { fakeIrina: scenarioFakeIrina, coworker: scenarioCoworker }[name];
      if (!run) throw bad("bad_scenario", "Unknown scenario.");
      const sc = await store.get("config#scenario");
      if (sc?.running) throw new ApiError(409, "busy", "A scenario is already running.");
      current = name;
      await store.put({ pk: "config#scenario", name, running: true, startedAt: iso() });
      await clearScenario(name);
      await store.put({ pk: "config#scenario#" + name, log: [], startedAt: iso() });
      run().catch((e) => logStep(`Stopped: ${e?.message ?? e}`))
        .finally(async () => { await logChain; await store.put({ pk: "config#scenario", name, running: false, finishedAt: iso() }); await store.bump("config#version"); });
      return actions.admin({ adminKey: key });
    },

    // Put the network back exactly as demo-data.json (removes agents, flags, strikes, new pairs).
    async resetDemo({ adminKey: key }) {
      requireAdmin(key);
      if (!demoData) throw new ApiError(503, "no_demo", "demo-data.json is missing.");
      if ((await store.get("config#scenario"))?.running) throw new ApiError(409, "busy", "Wait for the scenario to finish.");
      const v = (await store.get("config#version"))?.v ?? 0;
      for (const it of await store.scan("")) await store.delete(it.pk);
      for (const it of Object.values(structuredClone(demoData))) if (it.pk !== "config#version") await store.put(it);
      await store.put({ pk: "config#version", v: v + 1 });
      return actions.admin({ adminKey: key });
    },

    async admin({ adminKey: key, mock }) {
      requireAdmin(key);
      mock = mock === true;
      // Lazy deadline check (no scheduler), like Alin's resolveExpiredFlags.
      let s = await snapshot(mock);
      const expired = s.flags.filter((f) => ACTIVE.includes(f.status) && Date.parse(f.deadline) <= now().getTime());
      for (const f of expired) await resolveFlag(f.id, false, mock);
      if (expired.length) { await store.bump("config#version"); s = await snapshot(mock); }
      const answers = Object.fromEntries((await store.scan("answer#")).map((a) => [a.pk, a]));
      const name = (id) => s.people[id]?.name ?? id;
      const pairs = s.pairs.sort((a, b) => (a.at < b.at ? 1 : -1)).map((p) => ({
        pid: p.pid, kind: p.kind ?? "join", revoked: !!p.revoked, newcomer: p.newcomer, member: p.member, relation: p.relation, inverse: inverseOf(p), at: p.at, newcomerDone: p.newcomerDone, memberDone: p.memberDone, declined: !!p.declined,
        ...checkView(p), checkErrors: p.checkErrors ?? [],
      }));
      const exportRows = s.pairs.filter((p) => s.complete(p) && !p.sample).map((p) => {
        const a = answers[`answer#${p.pid}#${p.newcomer}`], b = answers[`answer#${p.pid}#${p.member}`];
        if (!a || !b) return null;
        return { pairId: p.pid, relation: p.relation, inverse: inverseOf(p), names: { newcomer: name(p.newcomer), member: name(p.member) },
          questions: p.questions, aiGuesses: p.aiGuesses ?? p.questions.map(() => ["", "", ""]),
          check: { outcome: p.outcome, score: p.score, reasons: p.reasons, results: p.results },
          answersA: a.answers, answersB: b.answers, secondsA: a.seconds, secondsB: b.seconds, collectedAt: p.at };
      }).filter(Boolean);
      // Everyone, removed included, with what the defense did to them.
      const everyone = Object.values(s.people).map((p) => ({ id: p.id, name: p.name, root: p.id === s.rootId, ai: !!p.ai,
        status: p.status === "removed" ? "removed" : s.flagged(p.id) ? "flagged" : s.human(p.id) ? "human" : s.inNetwork(p.id) ? "in network" : "joining",
        vouches: s.vouches(p.id), trust: p[s.trustField] ?? null, strikes: p.strikes ?? 0, trustPenalty: p.trustPenalty ?? 0,
        restricted: p.restricted ?? null, removedReason: p.removedReason ?? null }));
      const flags = s.flags.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).map((f) => ({ id: f.id, memberIds: f.memberIds, bridgeIds: f.bridgeIds ?? [],
        source: f.source, avgTrust: f.avgTrust ?? null, status: f.status, deadline: f.deadline, report: f.report ?? null,
        passed: f.memberIds.filter((m) => s.people[m] && !s.flagged(m) && s.people[m].status !== "removed") }));
      const sampleLoaded = (await store.scan("person#")).some((p) => p.sample);
      // AI attacks, with both sides' answers and the check's matches, to show why they failed.
      const attacks = s.pairs.filter((p) => p.attack).sort((a, b) => (a.at < b.at ? 1 : -1)).map((p) => {
        const a = answers[`answer#${p.pid}#${p.newcomer}`], b = answers[`answer#${p.pid}#${p.member}`];
        return { pid: p.pid, kind: p.kind ?? "join", attacker: p.newcomer, attackerName: name(p.newcomer), target: p.member, targetName: name(p.member),
          relation: p.relation, known: s.people[p.newcomer]?.aiKnown ?? "", at: p.at, newcomerDone: p.newcomerDone, memberDone: p.memberDone, declined: !!p.declined,
          sides: p.agentSides ?? null, memberAI: !!s.people[p.member]?.ai,
          scenario: p.scenario ?? "manual",
          questions: p.questions, aiAnswers: a?.answers ?? null, humanAnswers: b?.answers ?? null, aiGuesses: p.aiGuesses ?? null,
          ...checkView(p), results: p.results ?? null };
      });
      const scenario = (await store.get("config#scenario")) ?? null;
      const logs = { fakeIrina: (await store.get("config#scenario#fakeIrina"))?.log ?? [], coworker: (await store.get("config#scenario#coworker"))?.log ?? [] };

      return { ...publicView(s), pairs, export: exportRows, everyone, flags, mock, sampleLoaded, attacks, aiReady: !!impostor,
        agentsReady: !!(agent && scorer && cast), canReset: !!demoData, scenario, logs,
        cast: cast ? { fakeIrina: { agent: cast.fakeIrina.agent, target: cast.fakeIrina.target, fromDossier: !!cast.fakeIrina.fromDossier }, coworker: { agent: cast.coworker.agent, target: cast.coworker.target } } : null };
    },
  };

  return async function call(body) {
    const fn = actions[body?.action];
    if (!fn) throw bad("bad_action", "Unknown action.");
    return fn(body);
  };
}
