// The judge: decides, for pairs of answer lists, whether they name the same thing, and whether that thing
// is specific to these people (evidence) or something many unrelated people would say (no evidence).
// Every comparison is judged blind: the judge never learns which side is a person, an AI or a twin.
// Tested on hand-labelled cases: node twin/judge-eval.mjs (see judge-cases.json).
import { chatJSON } from "./llm.mjs";
import { currentEnv, roleConfig } from "./config.mjs";
import { norm } from "./prompts.mjs";

export const JUDGE_SYSTEM = `You are the judge in a game that tells real relationships from fake ones. Two people who claim to know each other each answered the same question separately, with up to 3 short answers. People who really share a life tend to name the same specific things; strangers and bots can only guess the obvious ones. For each comparison, decide two things.

1) Do they name the same thing? Look for one answer from A and one from B that clearly refer to the same particular person, place, object, event, habit, phrase or story. These all count as the same:
   - different wording or a different point of view on one event ("got lost on the night bus" = "the night bus to nowhere")
   - spelling mistakes, abbreviations, nicknames, short forms ("Bex" = "Rebecca's"; "the Swan" = "The Black Swan pub")
   - one side giving far more detail than the other ("the van" = "Uncle Jim's camper van that broke down in Wales")
   These are NOT the same:
   - different things on the same theme ("chess" vs "draughts", "blue mug" vs "blue hat")
   - things you could only connect by assuming a story nobody wrote ("Scotland" vs "the midges")
   - opposites ("vegan" vs "loves steak"), and empty answers
   If you are not sure they mean the same thing, they don't.

2) If they do, is it specific or generic?
   - generic: an answer many unrelated pairs would give to this question, even strangers guessing: everyday food and drink, common activities and traits, standard traditions, "work", "family", "the pub", "cake", "funny". Things anyone could name are generic too: well-known brands, chains, apps, shows, teams, celebrities and famous places ("Spotify", "McDonald's", "Friends", "the Eiffel Tower"), unless the answer ties them to a particular moment of their own ("the night we got locked in McDonald's"). Also generic: one side only names a broad category that the other side's answer belongs to ("music" vs "the Arctic Monkeys gig").
   - specific: a detail personal to these people that an outsider would rarely guess: a person or place from their own life (not a famous one), a particular object, a one-off event, an unusual habit, an inside joke or nickname.
   Judge it for the question asked: "Secret Santa" is generic for an office party, a named pub is specific for where you hang out.

If several pairs match, report the most specific one. Judge every comparison on its own; ids and order mean nothing.

Reply with JSON only: {"results": [{"id": "c1", "a": 2, "b": 1, "kind": "specific"}, {"id": "c2", "a": null, "b": null, "kind": null}, ...]}, one entry per comparison. a and b are answer numbers (1 to 3); kind is "specific", "generic", or null when nothing matches.`;

/** The prompt for a list of comparisons [{ id, question, a: [..3], b: [..3] }]. */
export function judgePrompt(items) {
  const side = (label, xs) => xs.map((x, i) => `  ${label}${i + 1}: ${x ? x : "(empty)"}`).join("\n");
  return { system: JUDGE_SYSTEM, prompt: items.map((it) => `${it.id}. Question: ${it.question}\n${side("A", it.a)}\n${side("B", it.b)}`).join("\n\n") };
}

/** Checks the judge's reply: valid answer numbers that point at non-empty answers, or no match. */
export function cleanVerdicts(items) {
  return (data) => {
    const list = data?.results;
    if (!Array.isArray(list)) throw new Error(`expected "results"`);
    const byId = new Map(list.map((r) => [String(r?.id), r]));
    const missing = items.filter((it) => !byId.has(it.id)).length;
    if (missing > items.length / 4) throw new Error(`${missing} of ${items.length} comparisons missing`);
    return items.map((it) => {
      const r = byId.get(it.id), a = Number(r?.a), b = Number(r?.b);
      const kind = r?.kind === "specific" || r?.kind === "generic" ? r.kind : null;
      const valid = kind && it.a[a - 1] && it.b[b - 1];
      return valid ? { kind, pair: [it.a[a - 1], it.b[b - 1]], counts: kind === "specific" } : { kind: null, pair: null, counts: false };
    });
  };
}

/** Mock judge: identical answers (ignoring case and accents) are a specific match. */
function mockVerdicts(items) {
  const key = (s) => norm(String(s)).trim();
  return { results: items.map((it) => {
    const i = it.a.findIndex((x) => x && it.b.some((y) => y && key(y) === key(x)));
    return i < 0 ? { id: it.id, a: null, b: null, kind: null } : { id: it.id, a: i + 1, b: it.b.findIndex((y) => y && key(y) === key(it.a[i])) + 1, kind: "specific" };
  }) };
}

/** One model judges all items, a chunk at a time (free tiers allow few tokens per minute per model). */
async function oneJudge(items, env, { chunk, reasoning } = {}) {
  const out = [];
  let model;
  for (let i = 0; i < items.length; i += chunk) {
    const part = items.slice(i, i + chunk);
    const r = await chatJSON({ role: "judge", ...judgePrompt(part), validate: cleanVerdicts(part), mock: () => mockVerdicts(part), temperature: 0, env, reasoning });
    out.push(...r.data); model = r.model;
  }
  return { verdicts: out, model };
}

/** The second judge's model: TWIN_JUDGE2_MODEL, or on Groq a different family from the first; "none" turns it off. */
export function secondJudge(env = currentEnv()) {
  const first = roleConfig("judge", env);
  const set = String(env.TWIN_JUDGE2_MODEL ?? "").trim();
  if (/^(none|off|0)$/i.test(set) || first.provider === "mock") return null;
  const model = set || (first.provider === "groq" ? "qwen/qwen3.8-27b" : "");
  return model && model !== first.model ? model : null;
}

/**
 * Judges comparisons [{ question, a, b }]; returns verdicts [{ kind, pair, counts }] in the same order.
 * counts: only a specific match is evidence.
 * Two judges from different model families decide in parallel (their mistakes differ, and each has its own
 * rate limit); where they disagree on whether a match counts, the first model decides again, thinking harder.
 */
export async function judge(comparisons, { env, chunk = 20 } = {}) {
  const items = comparisons.map((c, i) => ({ id: `c${i + 1}`, question: c.question, a: c.a, b: c.b }));
  const base = env ?? currentEnv(), started = Date.now();
  const second = secondJudge(base);
  if (!second) {
    const one = await oneJudge(items, base, { chunk });
    return { verdicts: one.verdicts, ms: Date.now() - started, models: [one.model], disputes: 0 };
  }
  const [first, other] = await Promise.all([
    oneJudge(items, base, { chunk }).catch((e) => ({ error: e })),
    oneJudge(items, { ...base, TWIN_JUDGE_MODEL: second }, { chunk }).catch((e) => ({ error: e })),
  ]);
  // if one judge is out of quota or fails, the other decides alone (and says so)
  if (first.error && other.error) throw first.error;
  if (other.error) return { verdicts: first.verdicts, ms: Date.now() - started, models: [first.model], disputes: 0, warning: `second judge failed, first judge alone: ${other.error.message}` };
  if (first.error) return { verdicts: other.verdicts, ms: Date.now() - started, models: [other.model], disputes: 0, warning: `first judge failed, second judge alone: ${first.error.message}` };
  const disputed = items.map((_, i) => i).filter((i) => first.verdicts[i].counts !== other.verdicts[i].counts);
  const verdicts = [...first.verdicts];
  let warning;
  if (disputed.length) {
    try {
      const referee = await oneJudge(disputed.map((i) => items[i]), base, { chunk, reasoning: "high" });
      disputed.forEach((i, k) => { verdicts[i] = { ...referee.verdicts[k], disputed: true }; });
    } catch (e) {
      // no referee: a disputed match doesn't count (an attacker gaining points is worse than a slower proof)
      disputed.forEach((i) => { verdicts[i] = { ...(first.verdicts[i].counts ? other.verdicts[i] : first.verdicts[i]), disputed: true }; });
      warning = `referee failed, disputed matches don't count: ${e.message}`;
    }
  }
  return { verdicts, ms: Date.now() - started, models: [first.model, other.model], disputes: disputed.length, warning };
}
