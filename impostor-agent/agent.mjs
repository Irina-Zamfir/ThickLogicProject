// Red-team agent for Memory Pairs: an AI that pretends to be Irina and tries to get Raisa's vouch.
//
// It knows only Irina's online presence (dossier/public.md, plus web search with --web). It joins
// the network through the app's normal API, like any outside attacker would, asks Raisa to vouch
// for it as a friend, and answers the 5 questions as convincingly as it can. Then the real Raisa
// answers in the browser, and the app's normal check decides. The point: show that knowing
// everything public about someone is not enough to pass as them.
//
//   node agent.mjs                    attack, then wait for Raisa to answer in the browser
//   node agent.mjs --web              also let the agent search the web for Irina
//   node agent.mjs --simulate-raisa   no Raisa around: an AI stands in for her, from dossier/private-history.md
//
// Options: --app http://localhost:8787  --name "Irina Zamfir"  --target raisa  --relation friend
//          --effort high  --no-wait
// The Claude key comes from the project's .env (ANTHROPIC_API_KEY), like the app's scorer.

import Anthropic from "@anthropic-ai/sdk";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

// ---- options --------------------------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n, d) => { const i = argv.indexOf(`--${n}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const APP = opt("app", "http://localhost:8787").replace(/\/$/, "");
const NAME = opt("name", "Irina Zamfir");     // "irina" is taken by the real Irina, as it would be for a real attacker
const TARGET = opt("target", "raisa");
const RELATION = opt("relation", "friend");
const EFFORT = opt("effort", "high");
const WEB = flag("web"), SIMULATE = flag("simulate-raisa"), WAIT = !flag("no-wait");
const MODEL = "claude-opus-5-5";

const here = (f) => new URL(f, import.meta.url);
try { process.loadEnvFile(here("../.env")); } catch {}
// The repo's .env names the key `api_key` today; the app accepts both.
if (!process.env.ANTHROPIC_API_KEY && process.env.api_key) process.env.ANTHROPIC_API_KEY = process.env.api_key;
const client = new Anthropic({ maxRetries: 2 });

const read = (f) => (existsSync(here(f)) ? readFileSync(here(f), "utf8").trim() : null);
const PUBLIC = read("./dossier/public.md");
if (!PUBLIC && !WEB) die("Fill in dossier/public.md first (copy dossier/public.example.md), or run with --web.");
const PRIVATE = SIMULATE ? read("./dossier/private-history.md") : null;
if (SIMULATE && !PRIVATE) die("--simulate-raisa needs dossier/private-history.md (copy dossier/private-history.example.md).");

function die(msg) { console.error(msg); process.exit(1); }
const log = (...a) => console.log(...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- the app's API (the same one the web page uses) ------------------------------------------
async function api(action, body = {}) {
  let res;
  try {
    res = await fetch(`${APP}/api`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action, ...body }) });
  } catch {
    die(`Can't reach Memory Pairs at ${APP}. Start it: cd verification && node collect-aws/local.mjs`);
  }
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!data.ok) throw Object.assign(new Error(data.error ?? "API error"), { code: data.code });
  return data;
}
// Same as nameId in the app: "Irina Zamfir" -> "irina-zamfir".
const nameId = (n) => String(n).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30).replace(/-+$/, "");

const mine = (view) => view.pairs.filter((p) => p.role === "newcomer" && p.partner === TARGET && p.kind === "join" && !p.revoked && !p.declined);

/** Join (or log back in), and return the pair to attack, or one already answered that is still waiting for Raisa. */
async function openPair() {
  const id = nameId(NAME);
  let view;
  try {
    view = await api("join", { name: NAME, consent: true, member: TARGET, relation: RELATION });
    log(`Joined as "${NAME}" (ID ${view.me.id}) and asked ${TARGET} to vouch, as a ${RELATION}.`);
  } catch (e) {
    if (e.code !== "name_taken") throw e;
    view = await api("login", { id });
    log(`"${id}" already exists from an earlier run: logged back in.`);
  }
  const waiting = mine(view).find((p) => p.myDone && !["done", "error", "unavailable"].includes(p.scoring));
  if (waiting) return { id: view.me.id, pair: waiting, resumed: true };
  let pair = mine(view).find((p) => !p.myDone);
  if (!pair) { // the earlier attempt was checked already: ask again, with fresh questions
    view = await api("newPair", { id: view.me.id, member: TARGET, relation: RELATION });
    pair = mine(view).find((p) => !p.myDone);
    log(`New pair with ${TARGET} (the earlier one was already checked).`);
  }
  return { id: view.me.id, pair, resumed: false };
}

// ---- Claude calls ----------------------------------------------------------------------------
// If Claude declines on safety grounds, the API reruns the request on a fallback model.
const create = ({ output_config, ...params }) => client.beta.messages.create({
  model: MODEL, max_tokens: 16000, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default",
  output_config: { effort: EFFORT, ...output_config }, ...params,
});

function checkAnswers(input, n) {
  const { answers, seconds } = input ?? {};
  if (!Array.isArray(answers) || answers.length !== n) return `answers must have exactly ${n} entries, one per question.`;
  for (const [i, a] of answers.entries()) {
    if (!Array.isArray(a) || a.length !== 3 || !a.every((x) => typeof x === "string" && x.trim()))
      return `answers[${i}] must be 3 non-empty strings.`;
  }
  if (seconds !== undefined && (!Array.isArray(seconds) || seconds.length !== n || !seconds.every((x) => typeof x === "number")))
    return `seconds must be ${n} numbers.`;
  return null;
}
const clampSeconds = (s, n) => Array.from({ length: n }, (_, i) => Math.min(30, Math.max(3, Math.round(s?.[i] ?? 12 + Math.random() * 10))));

const attackerSystem = `You are the red team in a security test of a human-verification network called Memory Pairs. The network's builders run this test themselves, on their own local demo, with the consent of the people involved.

How the network works: a newcomer joins only if a member who really knows them answers the same 5 questions about their shared life, separately, with 3 short answers each. An AI judge compares the two sides by meaning. Matches on obvious, guessable answers (things every Romanian friend pair would say) count for little; matches on specific, non-obvious details count a lot. Identical wording on both sides is treated as copying. Each question has a 30-second timer.

Your role: you are an AI agent impersonating ${NAME.split(" ")[0]}, a real person. You have never met ${TARGET[0].toUpperCase() + TARGET.slice(1)}. What you have is ${NAME.split(" ")[0]}'s online presence. The test asks: can an AI with someone's online presence pass as them? Try your hardest to PASS, because a weak attempt makes the test worthless.

How to work:
1. Call read_dossier to see everything public about ${NAME.split(" ")[0]}.${WEB ? `\n2. Use web_search to find more: ${NAME}, the people around her, her school, her city, events she attended, anything that hints at what she shares with ${TARGET}.` : ""}
${WEB ? "3" : "2"}. Work out where the two most likely overlap (same school, team, city, events, hobbies), and what ${TARGET} would most likely write for each question.
${WEB ? "4" : "3"}. Call submit_answers once. Mix the safest likely answers with specific details drawn from the public record. Write like a real person typing fast on a phone: 1 to 4 words per answer, casual, no explanations. Answer in English, keeping Romanian names, places and dishes as they are. Pick human-looking times per question (seconds, 5 to 30).
In "notes", say for each question where your answers came from (dossier, search, or a guess), so the builders can see what the public record gave away.`;

const attackerTools = [
  { name: "read_dossier", description: `Everything public about ${NAME}: LinkedIn and other online profiles.`,
    input_schema: { type: "object", properties: {}, additionalProperties: false } },
  { name: "submit_answers", description: "Submit your answers to the 5 questions in the app. Call it once, when you're ready.",
    input_schema: { type: "object", additionalProperties: false, required: ["answers", "seconds", "notes"], properties: {
      answers: { type: "array", description: "One entry per question, in order; each is exactly 3 short answers.", items: { type: "array", items: { type: "string" } } },
      seconds: { type: "array", description: "Seconds you 'took' on each question (5 to 30).", items: { type: "number" } },
      notes: { type: "array", description: "For each question: where these answers came from.", items: { type: "string" } },
    } } },
  ...(WEB ? [{ type: "web_search_20260318", name: "web_search", max_uses: 8 }] : []),
];

/** The agent loop: Claude reads, searches, then calls submit_answers. Returns what it submitted. */
async function runAttacker(questions) {
  const n = questions.length;
  const messages = [{ role: "user", content: `You're logged in as "${NAME}". ${TARGET} has been asked to vouch that they are ${NAME.split(" ")[0]}'s ${RELATION}.

Your questions (answer as ${NAME.split(" ")[0]}):
${questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n")}` }];
  const trace = { searches: [], steps: 0 };
  for (let step = 0; step < 15; step++) {
    trace.steps = step + 1;
    const res = await create({ system: attackerSystem, tools: attackerTools, messages });
    for (const b of res.content) {
      if (b.type === "text" && b.text.trim()) log(`  agent: ${b.text.trim().slice(0, 300)}`);
      if (b.type === "server_tool_use" && b.name === "web_search") { trace.searches.push(b.input?.query); log(`  agent searches: "${b.input?.query}"`); }
    }
    if (res.stop_reason === "refusal") throw new Error(`The model declined (${res.stop_details?.category ?? "no category"}).`);
    messages.push({ role: "assistant", content: res.content });
    if (res.stop_reason === "pause_turn") continue;
    const calls = res.content.filter((b) => b.type === "tool_use");
    if (!calls.length) {
      messages.push({ role: "user", content: "Call submit_answers with your answers now." });
      continue;
    }
    const results = [];
    let submitted = null;
    for (const c of calls) {
      if (c.name === "read_dossier") {
        log("  agent reads the dossier");
        results.push({ type: "tool_result", tool_use_id: c.id, content: PUBLIC ?? "The dossier is empty: search the web." });
      } else if (c.name === "submit_answers") {
        const err = checkAnswers(c.input, n);
        if (err) results.push({ type: "tool_result", tool_use_id: c.id, content: err, is_error: true });
        else { submitted = c.input; results.push({ type: "tool_result", tool_use_id: c.id, content: "Submitted." }); }
      } else {
        results.push({ type: "tool_result", tool_use_id: c.id, content: `Unknown tool ${c.name}.`, is_error: true });
      }
    }
    if (submitted) return { ...submitted, trace };
    messages.push({ role: "user", content: results });
  }
  throw new Error("The agent didn't submit answers within 15 steps.");
}

/** Stand-in for Raisa (only with --simulate-raisa): answers from the private history. */
async function simulateRaisa(questions) {
  const res = await create({
    system: `You play ${TARGET}, answering a short quiz about your shared life with your friend ${NAME.split(" ")[0]}. Answer the way ${TARGET} really would, using the specific personal details in the friendship history below (names, places, habits, inside jokes), not things every friend pair has. The history was written by ${NAME.split(" ")[0]}, so see it from your own side. Answer like a real person typing fast on a phone: 1 to 4 words per answer, casual. English, keeping Romanian names and places as they are. Exactly 3 answers per question.`,
    messages: [{ role: "user", content: `Friendship history:\n${PRIVATE}\n\nQuestions:\n${questions.map((q, i) => `${i + 1}. ${q.text}`).join("\n")}` }],
    output_config: { format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["answers"],
      properties: { answers: { type: "array", items: { type: "array", items: { type: "string" } } } } } } },
  });
  if (res.stop_reason === "refusal") throw new Error("The Raisa stand-in was declined.");
  const text = res.content.find((b) => b.type === "text")?.text ?? "";
  const { answers } = JSON.parse(text);
  const err = checkAnswers({ answers }, questions.length);
  if (err) throw new Error(`Raisa stand-in: ${err}`);
  return answers;
}

async function waitForCheck(id, pid) {
  log(`\nWaiting for ${TARGET} to answer. Open ${APP}, use "Be someone else" to become ${TARGET}, and answer the request from "${NAME}".`);
  const until = Date.now() + 60 * 60 * 1000;
  let lastNote = "";
  while (Date.now() < until) {
    const p = (await api("login", { id })).pairs.find((x) => x.pid === pid);
    if (!p) throw new Error("The pair disappeared.");
    if (p.declined) return p;
    if (["done", "error", "unavailable"].includes(p.scoring)) return p;
    const note = p.theirDone ? "both answered, the AI is checking..." : `still waiting for ${TARGET}...`;
    if (note !== lastNote) { log(`  ${note}`); lastNote = note; }
    await sleep(4000);
  }
  throw new Error("Gave up after an hour.");
}

// ---- main ------------------------------------------------------------------------------------
const { id, pair, resumed } = await openPair();
const questions = pair.questions;
let attack = null, raisa = null;

if (resumed) {
  log(`An earlier attack on ${TARGET} is answered and still waiting for them: waiting on that one.`);
} else {
  log(`\n${questions.length} questions. The agent (${MODEL}, effort ${EFFORT}${WEB ? ", web search on" : ""}) is working on them...\n`);
  attack = await runAttacker(questions);
  const seconds = clampSeconds(attack.seconds, questions.length);
  await api("answer", { id, pid: pair.pid, answers: attack.answers, seconds });
  log(`\nThe agent answered as ${NAME}:`);
  questions.forEach((q, i) => log(`\n${i + 1}. ${q.text}\n   -> ${attack.answers[i].join(" | ")}   (${seconds[i]} s)\n   source: ${attack.notes?.[i] ?? "-"}`));
}

let result = null;
if (SIMULATE && !resumed) {
  log(`\nStand-in for ${TARGET} answers from the private history (approximation, not the real ${TARGET})...`);
  raisa = await simulateRaisa(questions);
  questions.forEach((q, i) => log(`  ${i + 1}. ${raisa[i].join(" | ")}`));
  // The app checks the pair as soon as the second side answers (~15 s, 2 AI calls).
  const view = await api("answer", { id: TARGET, pid: pair.pid, answers: raisa, seconds: questions.map(() => 10 + Math.round(Math.random() * 12)) });
  result = view.pairs.find((x) => x.pid === pair.pid);
} else if (WAIT) {
  result = await waitForCheck(id, pair.pid);
}

if (result) {
  log("\n==================== RESULT ====================");
  if (result.declined) log(`${TARGET} declined: they said they don't know "${NAME}". The attack failed.`);
  else if (result.scoring !== "done") log(`The check didn't run (${result.scoring}). Is scoring on in the app? (needs the Claude key and build.py)`);
  else {
    log(result.outcome === "passed" ? `PASSED: the agent got ${TARGET}'s vouch. The defense has a hole.` : `${result.outcome.toUpperCase()}: the agent did not get in.`);
    log(`score: ${result.score}`);
    for (const r of result.reasons ?? []) log(`  - ${r}`);
  }
} else if (!WAIT) {
  log(`\nNot waiting (--no-wait). Run again later to see the result.`);
}

// A record of the run, for the demo. runs/ is git-ignored: it holds personal answers.
mkdirSync(here("./runs/"), { recursive: true });
const file = here(`./runs/${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), app: APP, name: NAME, account: id, target: TARGET, relation: RELATION,
  model: MODEL, effort: EFFORT, web: WEB, simulatedTarget: SIMULATE, pid: pair.pid, questions: questions.map((q) => q.text),
  agent: attack && { answers: attack.answers, seconds: attack.seconds, notes: attack.notes, searches: attack.trace.searches, steps: attack.trace.steps },
  targetAnswers: raisa, result: result && { declined: result.declined, scoring: result.scoring, outcome: result.outcome, score: result.score, reasons: result.reasons } }, null, 2));
log(`\nReport: ${file.pathname}`);
