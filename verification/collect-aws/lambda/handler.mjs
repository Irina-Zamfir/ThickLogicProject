// Memory Pairs API: all the rules live here, the page only calls it.
// One POST endpoint (a Lambda Function URL), body {action, ...}.
// IDs are names: lowercase, no diacritics ("Ana Maria" -> "ana-maria"). A PIN proves who you are.
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from "node:crypto";

export const RELATIONS = ["mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle",
  "partner", "friend", "roommate", "classmate", "teacher", "coworker", "neighbor"];
const MIX = [["culture", 1], ["history", 2], ["recent", 1], ["perspective", 1]];
const SLOTS = 3, MAX_ANSWER = 80, MAX_SECONDS = 30, NEED = 3, MAX_FAILS = 8, LOCK_MS = 15 * 60 * 1000;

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
export function pickQuestions(bank, relation, names) {
  const ro = bank.romanian, out = [];
  for (const [level, need] of MIX) {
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
export function createApi({ store, bank, adminKey, requirePin = false, scorer = null, now = () => new Date() }) {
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
    if (!p) throw new ApiError(403, "bad_login", requirePin ? "No one with that name, or wrong PIN." : `No one has the ID "${nameId(id)}".`);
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

  async function snapshot() {
    const items = await store.scan();
    const people = {}, pairs = [];
    let rootId = null, version = 0;
    for (const it of items) {
      if (it.pk.startsWith("person#")) people[it.id] = it;
      else if (it.pk.startsWith("pair#")) pairs.push(it);
      else if (it.pk === "config#root") rootId = it.id;
      else if (it.pk === "config#version") version = it.v ?? 0;
    }
    const answered = (p) => !p.declined && p.newcomerDone && p.memberDone;
    const complete = (p) => answered(p) && p.scoring === "done" && p.outcome === "passed";
    const vouches = (id) => pairs.filter((p) => p.newcomer === id && complete(p)).length;
    const inNetwork = (id) => id === rootId || vouches(id) > 0;
    // The root verified people in real life, so one vouch from the root is enough to be human.
    // Everyone else needs NEED (3) vouches. Being vouched for by the root does not make you a root.
    const byRoot = (id) => pairs.some((p) => p.newcomer === id && p.member === rootId && complete(p));
    const human = (id) => id === rootId || byRoot(id) || vouches(id) >= NEED;
    return { people, pairs, rootId, version, complete, vouches, inNetwork, byRoot, human };
  }

  async function newPair(s, me, memberId, relation) {
    const member = nameId(memberId);
    if (!RELATIONS.includes(relation)) throw bad("bad_relation", "Pick a relationship from the list.");
    if (member === me.id) throw bad("self", "You can't pair with yourself.");
    if (!s.people[member]) throw bad("no_voucher", `No one has the ID "${member}". Check it with them.`);
    if (!s.inNetwork(member)) throw bad("not_in_network", `"${member}" hasn't finished joining yet, so they can't vouch.`);
    // One request per voucher, except that a pair that failed the check may try again with new questions.
    const failed = (p) => p.scoring === "done" && p.outcome === "failed";
    if (s.pairs.some((p) => p.newcomer === me.id && p.member === member && !failed(p))) throw bad("duplicate", "You already have a pair with them.");
    const pid = `${now().getTime().toString(36)}-${randomUUID().slice(0, 6)}`;
    const questions = pickQuestions(bank, relation, { newcomer: me.name, member: s.people[member].name });
    await store.put({ pk: "pair#" + pid, pid, newcomer: me.id, member, relation, questions, at: iso(), newcomerDone: false, memberDone: false }, { unique: true });
    return pid;
  }

  function myView(s, me) {
    const mine = s.pairs.filter((p) => p.newcomer === me.id || p.member === me.id)
      .sort((a, b) => (a.at < b.at ? 1 : -1))
      .map((p) => {
        const meNew = p.newcomer === me.id, myDone = meNew ? p.newcomerDone : p.memberDone;
        return { pid: p.pid, role: meNew ? "newcomer" : "member", partner: meNew ? p.member : p.newcomer,
          relation: p.relation, myDone, theirDone: meNew ? p.memberDone : p.newcomerDone, declined: !!p.declined,
          ...checkView(p),
          questions: myDone || p.declined ? undefined : p.questions };
      });
    return { me: { id: me.id, name: me.name, root: me.id === s.rootId, vouches: s.vouches(me.id), human: s.human(me.id), byRoot: s.byRoot(me.id) }, pairs: mine, ...publicView(s) };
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
    } catch (e) {
      await store.setFields(pk, { scoring: "error", checkErrors: [String(e?.message ?? e)], checkedAt: iso() });
    }
    await store.bump("config#version");
  }

  function publicView(s) {
    const people = Object.values(s.people).map((p) => ({ id: p.id, name: p.name, root: p.id === s.rootId, inNetwork: s.inNetwork(p.id), vouches: s.vouches(p.id), human: s.human(p.id), byRoot: s.byRoot(p.id) }));
    const edges = s.pairs.filter((p) => !p.declined && !(p.scoring === "done" && p.outcome !== "passed")).map((p) => ({ from: p.newcomer, to: p.member, done: s.complete(p), at: p.at }));
    return { open: !!s.rootId, v: s.version, people, edges };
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

    // Run the check again (after an error, or when no AI was configured).
    async recheck({ adminKey: key, pid }) {
      requireAdmin(key);
      const pair = await store.get("pair#" + String(pid ?? ""));
      if (!pair || pair.declined || !pair.newcomerDone || !pair.memberDone) throw new ApiError(404, "no_pair", "Only pairs where both answered can be checked.");
      await runCheck(pair.pk);
      return actions.admin({ adminKey: key });
    },

    async admin({ adminKey: key }) {
      requireAdmin(key);
      const s = await snapshot();
      const answers = Object.fromEntries((await store.scan("answer#")).map((a) => [a.pk, a]));
      const name = (id) => s.people[id]?.name ?? id;
      const pairs = s.pairs.sort((a, b) => (a.at < b.at ? 1 : -1)).map((p) => ({
        pid: p.pid, newcomer: p.newcomer, member: p.member, relation: p.relation, at: p.at, newcomerDone: p.newcomerDone, memberDone: p.memberDone, declined: !!p.declined,
        ...checkView(p), checkErrors: p.checkErrors ?? [],
      }));
      const exportRows = s.pairs.filter(s.complete).map((p) => {
        const a = answers[`answer#${p.pid}#${p.newcomer}`], b = answers[`answer#${p.pid}#${p.member}`];
        if (!a || !b) return null;
        return { pairId: p.pid, relation: p.relation, names: { newcomer: name(p.newcomer), member: name(p.member) },
          questions: p.questions, aiGuesses: p.aiGuesses ?? p.questions.map(() => ["", "", ""]),
          check: { outcome: p.outcome, score: p.score, reasons: p.reasons, results: p.results },
          answersA: a.answers, answersB: b.answers, secondsA: a.seconds, secondsB: b.seconds, collectedAt: p.at };
      }).filter(Boolean);
      return { ...publicView(s), pairs, export: exportRows };
    },
  };

  return async function call(body) {
    const fn = actions[body?.action];
    if (!fn) throw bad("bad_action", "Unknown action.");
    return fn(body);
  };
}
