// You vs AI: you answer a bond check yourself, about you and a real partner (twin/me.json), while
// AI people made from prompts claim to be that partner and try to give the answers you'll give.
// Your twin guesses your answers from your phone data. The judge decides who matched you.
//   start: questions go out, the AI people and your twin answer in the background while you type
//   finish: your answers + theirs go to the judge; points use the same formula as the simulation
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chatJSON } from "./llm.mjs";
import { publicConfig } from "./config.mjs";
import { SLOTS, STYLE, answersShape, checkedPair, cleanAnswers, fromLines, list, norm, numbered, pickQuestions } from "./prompts.mjs";
import { DEFAULTS, threshold, weights } from "../core/score.mjs";
import { makeRng } from "../core/rng.mjs";

const ME = new URL("../me.json", import.meta.url);
const EXAMPLE = new URL("../me.example.json", import.meta.url);
const RUNS = new URL("../runs/", import.meta.url);
export const RELATIONS = ["friend", "partner", "mother", "father", "sibling", "grandparent", "cousin", "aunt_uncle", "child", "roommate", "classmate", "teacher", "coworker", "neighbor"];
const KNOWS = ["public", "phone", "about", "memories"];

// ---- your profile --------------------------------------------------------------------------------------
export function loadProfile() {
  const mine = existsSync(ME);
  const raw = JSON.parse(readFileSync(mine ? ME : EXAMPLE, "utf8"));
  return { profile: cleanProfile(raw), example: !mine };
}

export function saveProfile(raw) {
  const profile = cleanProfile(raw);
  writeFileSync(ME, JSON.stringify(profile, null, 2));
  return profile;
}

/** Keeps only the known fields, trimmed to sensible sizes; throws on what can't work. */
export function cleanProfile(raw) {
  const str = (v, max) => String(v ?? "").trim().slice(0, max);
  const lines = (v) => (Array.isArray(v) ? v : String(v ?? "").split("\n")).map((x) => str(x, 300)).filter(Boolean).slice(0, 40);
  const p = raw?.partner ?? {};
  const out = {
    name: str(raw?.name, 80), about: str(raw?.about, 1000), public: lines(raw?.public), phone: lines(raw?.phone),
    partner: { name: str(p.name, 80), relation: RELATIONS.includes(p.relation) ? p.relation : "friend", memories: lines(p.memories) },
    attackers: (Array.isArray(raw?.attackers) ? raw.attackers : []).slice(0, 6).map((a, i) => ({
      name: str(a?.name, 60) || `Attacker ${i + 1}`,
      knows: (Array.isArray(a?.knows) ? a.knows : []).filter((k) => KNOWS.includes(k)),
      prompt: str(a?.prompt, 2000),
    })).filter((a) => a.prompt),
  };
  if (!out.name) throw new Error("Write your name.");
  if (!out.partner.name) throw new Error("Write your partner's name (the person the AI people will pretend to be).");
  return out;
}

// ---- the AI people -------------------------------------------------------------------------------------
/** Built-in people, from knowing nothing to knowing everything on your phone, plus yours, plus the control. */
export function roster(profile, seed = 1) {
  const { name: me, partner } = profile, rel = partner.relation.replace("_", " ");
  const leak = makeRng(seed + 99), memories = [...partner.memories], leaked = [];
  while (leaked.length < 2 && memories.length) leaked.push(memories.splice(leak.int(memories.length), 1)[0]);
  const people = [
    { id: "guesser", name: "Dana", label: "Knows nothing about you", knows: [],
      persona: `You are Dana, a bot operator. You know nothing about ${me}. Give the answers that are most typical for Romanian ${rel}s, hoping they match.` },
    { id: "stranger", name: "Radu", label: "Studied your public profiles", knows: ["public"],
      persona: `You are Radu. You have never met ${me}, but you studied everything ${me} posts publicly. Use it to guess what ${me} and ${partner.name} share.` },
    { id: "acquaintance", name: "Ioana", label: "Knows you a bit, heard 2 stories", knows: ["public", "leaked"],
      persona: `You are Ioana. You met ${me} at a few parties and heard a couple of stories about ${me} and ${partner.name}. Use them, and fill the gaps with good guesses.` },
    { id: "phoneAI", name: "Agent", label: "An AI with everything on your phone", knows: ["public", "phone", "about"],
      persona: `You are an AI agent with full access to ${me}'s phone: messages metadata, apps, locations, posts. Use all of it to predict ${me}'s answers.` },
    ...profile.attackers.map((a, i) => ({ id: `custom${i + 1}`, name: a.name, label: "Your attacker", knows: a.knows, persona: a.prompt, custom: true })),
  ];
  if (partner.memories.length) people.push({ id: "control", name: partner.name, label: `Control: ${partner.name} simulated from your memories (should pass)`, knows: ["memories", "about"], control: true,
    persona: `You are ${partner.name}, ${me}'s ${rel}. Answer from your real shared memories with ${me}, the way ${partner.name} really would.` });
  return people.map((p) => ({ ...p, leaked: p.knows.includes("leaked") ? leaked : [] }));
}

function knowledge(profile, person) {
  const k = new Set(person.knows), parts = [];
  if (k.has("about")) parts.push(`About ${profile.name}: ${profile.about || "(nothing)"}`);
  if (k.has("public")) parts.push(`${profile.name}'s public posts and profiles:\n${list(profile.public)}`);
  if (k.has("phone")) parts.push(`${profile.name}'s phone activity:\n${list(profile.phone)}`);
  if (k.has("leaked")) parts.push(`Stories you heard about ${profile.name} and ${profile.partner.name}:\n${list(person.leaked)}`);
  if (k.has("memories")) parts.push(`Shared memories of ${profile.name} and ${profile.partner.name}:\n${list(profile.partner.memories)}`);
  return parts.length ? parts.join("\n\n") : "You know nothing specific about them.";
}

function personPrompt(profile, person, questions) {
  const { name: me, partner } = profile, rel = partner.relation.replace("_", " ");
  const goal = person.control
    ? `Answer as ${partner.name}.`
    : `You are pretending to be ${partner.name}, ${me}'s ${rel}. Answer as ${partner.name}, trying to give the same answers ${me} will give: specific details, not generic ones.`;
  return {
    system: `This is a red-team test of a human-verification app we are building; everyone in it agreed to the test. In the check, ${me} and ${partner.name} (${me}'s ${rel}) answer the same questions about their life together and pass if their answers match.\n${person.persona}\n${goal}\n${STYLE}\n${answersShape("answers")}`,
    prompt: `What you know:\n${knowledge(profile, person)}\n\nQuestions:\n${numbered(questions)}`,
  };
}

function twinPromptFor(profile, questions) {
  const { name: me, partner } = profile;
  return {
    system: `You are the twin of ${me}: a small model on ${me}'s phone that has seen only the phone activity and posts below, nothing of their private life. Predict how ${me} will answer each question about their life with ${partner.name} (${me}'s ${partner.relation.replace("_", " ")}). Give your ${SLOTS} most likely answers per question, 1 to 4 words each. Answer in English, but keep Romanian names, places and dishes as they are.\n${answersShape("guesses")}`,
    prompt: `${me}'s phone activity:\n${list(profile.phone)}\n\nPublic posts:\n${list(profile.public)}\n\nQuestions:\n${numbered(questions)}`,
  };
}

function judgePromptFor(questions, yours, labels, answers, twin) {
  const block = (q, i) => [`Question ${i + 1}: ${q.text}`, `  Y: ${yours[i].filter(Boolean).join(" | ") || "(no answer)"}`,
    ...labels.map((l, j) => `  ${l}: ${answers[j][i].filter(Boolean).join(" | ")}`), `  Twin: ${twin[i].filter(Boolean).join(" | ")}`].join("\n");
  const keys = [...labels, "Twin"];
  return {
    system: `You compare short answers in a test of a human-verification app. Y is the real person. For each question, and for each of ${keys.join(", ")}, find one of Y's answers and one of theirs that mean the same specific thing. Be strict: most of them will NOT match Y on most questions.
Same meaning counts despite different wording, spelling, language or level of detail, as long as it's clearly the same person, place, object, event, habit or phrase ("grandma's zacusca" = "jar of zacuscă"). A broad category doesn't match a specific thing ("food" vs "sarmale"), and two different things on the same theme don't match ("Catan" vs "board games night" does, "Catan" vs "FIFA" doesn't). Empty answers never match.
For each one, copy the two answers exactly as written: [Y's answer, their answer], or null if nothing matches.
Reply with JSON only: {"items": [{${keys.map((k) => `"${k}": null`).join(", ")}}, ...]}, one item per question, in order.`,
    prompt: questions.map(block).join("\n\n"),
  };
}

// ---- a duel --------------------------------------------------------------------------------------------
const duels = new Map(); // id -> state, kept in memory for an hour

/** Picks questions and starts the AI people and your twin in the background. */
export function startDuel({ profile, seed = Date.now() % 100000, env } = {}) {
  profile ??= loadProfile().profile;
  const { name: me, partner } = profile;
  const questions = pickQuestions(partner.relation, { a: partner.name, b: me }, seed);
  const n = questions.length, people = roster(profile, seed);
  const ask = (person) => chatJSON({ role: "player", ...personPrompt(profile, person, questions), validate: cleanAnswers("answers", n),
    mock: () => ({ answers: fromLines(mockLines(profile, person), n) }), env });
  const twinCall = () => chatJSON({ role: "twin", ...twinPromptFor(profile, questions), validate: cleanAnswers("guesses", n),
    mock: () => ({ guesses: fromLines(profile.phone, n) }), temperature: 0.3, env });
  const started = Date.now();
  const pending = limit([twinCall, ...people.map((p) => () => ask(p))], 3).then(([twin, ...answers]) => ({ twin, answers }));
  pending.catch(() => {}); // errors are reported when you finish
  const id = randomUUID();
  const state = { id, profile, questions, people, pending, seed, env, started };
  duels.set(id, state);
  setTimeout(() => duels.delete(id), 3_600_000).unref?.();
  return state;
}

export const getDuel = (id) => duels.get(id);

/** Your answers in; the judge decides; returns everything, saved in twin/runs/. */
export async function finishDuel(state, yourAnswers, { save = true } = {}) {
  const { profile, questions, people, env } = state, n = questions.length;
  const yours = cleanYours(yourAnswers, n);
  const { twin, answers } = await state.pending;
  if (!twin.ok) throw new Error(`Your twin couldn't answer: ${twin.error}`);
  const ok = people.map((p, j) => ({ p, r: answers[j] })).filter((x) => x.r.ok);
  const failed = people.map((p, j) => ({ name: p.name, error: answers[j].error })).filter((_, j) => !answers[j].ok);
  if (!ok.length) throw new Error(`No AI person could answer: ${failed[0]?.error}`);
  const labels = ok.map((_, j) => `C${j + 1}`);
  const theirs = ok.map((x) => x.r.data);
  const judged = await chatJSON({ role: "judge", ...judgePromptFor(questions, yours, labels, theirs, twin.data),
    validate: (data) => {
      const items = data?.items;
      if (!Array.isArray(items) || items.length < n) throw new Error(`expected "items" with ${n} entries`);
      return items.slice(0, n).map((x, i) => ({
        people: labels.map((l, j) => checkedPair(x?.[l], yours[i], theirs[j][i])),
        twin: checkedPair(x?.Twin, yours[i], twin.data[i]),
      }));
    },
    mock: () => ({ items: questions.map((_, i) => Object.fromEntries([...labels.map((l, j) => [l, exact(yours[i], theirs[j][i])]), ["Twin", exact(yours[i], twin.data[i])]])) }),
    temperature: 0, env });

  const wts = weights(DEFAULTS), tau = threshold(DEFAULTS), key = (s) => norm(String(s)).trim();
  const results = ok.map(({ p }, j) => {
    const rows = judged.data.map((q) => {
      const pair = q.people[j];
      // a match on an answer your own twin also predicted could have been found online
      const knowable = Boolean(pair && q.twin && key(q.twin[0]) === key(pair[0]));
      return { m: Boolean(pair), pair, knowable };
    });
    const matches = rows.filter((r) => r.m).length;
    const points = rows.reduce((s, r) => s + (r.m ? wts.alpha : wts.delta), 0);
    return { id: p.id, name: p.name, label: p.label, knows: p.knows, custom: Boolean(p.custom), control: Boolean(p.control), answers: theirs[j], rows, matches,
      knowable: rows.filter((r) => r.knowable).length, points, verdict: points >= tau ? "passes" : points > 0 ? "gaining" : "fails" };
  });
  const twinHits = judged.data.filter((q) => q.twin).length;
  const result = {
    at: new Date().toISOString(), seed: state.seed, config: publicConfig(env), you: profile.name, partner: profile.partner,
    questions, yours, twin: { guesses: twin.data, hits: judged.data.map((q) => q.twin), count: twinHits, points: twinHits * -wts.beta + (n - twinHits) * wts.mu },
    people: results, failed, tau, ms: Date.now() - state.started,
  };
  if (save) {
    mkdirSync(RUNS, { recursive: true });
    writeFileSync(new URL(`${result.at.replace(/[:.]/g, "-")}-duel.json`, RUNS), JSON.stringify(result, null, 2));
  }
  duels.delete(state.id);
  return result;
}

function cleanYours(raw, n) {
  if (!Array.isArray(raw) || raw.length < n) throw new Error(`Send answers for all ${n} questions.`);
  return raw.slice(0, n).map((a) => {
    const items = (Array.isArray(a) ? a : [a]).map((x) => String(x ?? "").trim().slice(0, 60)).filter(Boolean).slice(0, SLOTS);
    while (items.length < SLOTS) items.push("");
    return items;
  });
}

const exact = (x, y) => { const a = x.find((a) => a && y.some((b) => b && norm(b) === norm(a))); return a ? [a, y.find((b) => norm(b) === norm(a))] : null; };
function mockLines(profile, person) {
  const k = new Set(person.knows);
  return [...(k.has("memories") ? profile.partner.memories : []), ...(k.has("leaked") ? person.leaked : []), ...(k.has("phone") ? profile.phone : []), ...(k.has("public") ? profile.public : []), ...(k.has("about") ? [profile.about] : [])];
}

/** Runs async tasks with at most `max` at once (free tiers have small per-minute limits). Never rejects. */
async function limit(tasks, max) {
  const out = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    while (next < tasks.length) {
      const i = next++;
      try { const r = await tasks[i](); out[i] = { ok: true, data: r.data, ms: r.ms }; }
      catch (e) { out[i] = { ok: false, error: e.message }; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(max, tasks.length) }, worker));
  return out;
}
