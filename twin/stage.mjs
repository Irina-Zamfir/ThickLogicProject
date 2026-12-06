// The stage round (see live/stage.mjs and stage.html).
//   node twin/stage.mjs               what the stage will show
//   node twin/stage.mjs example [n]   makes the example again: Emma joins, Jack vouches, both played by AI from
//                                     their memories (made-up people); n picks other questions
// To use a real round instead: play "Check two real people" in the demo, then "Save for the stage" on the result.
import { chatJSON } from "./live/llm.mjs";
import { CAST, cleanAnswers, mockPlayer, pickQuestions, playerPrompt, relationFor } from "./live/prompts.mjs";
import { buildStage, loadStage, saveStage } from "./live/stage.mjs";

const [cmd, arg] = process.argv.slice(2);

if (cmd === "example") {
  const sc = CAST.scenarios.find((s) => s.id === "friends");
  const [a, b] = [CAST.people[sc.a], CAST.people[sc.b]];
  const questions = pickQuestions(sc.relation, { a: a.name, b: b.name }, Number(arg) || 7);
  const n = questions.length;
  const side = (me, other, s) => ({ kind: "human", me, other, relation: relationFor(sc.relation, s), questions });
  console.log(`Emma and Jack answer from their memories (AI-played)...`);
  const answers = await Promise.all([side(sc.a, sc.b, "a"), side(sc.b, sc.a, "b")].map((s) =>
    chatJSON({ role: "player", ...playerPrompt(s), validate: cleanAnswers("answers", n), mock: () => mockPlayer(s, n) }).then((r) => r.data)));
  console.log(`An AI posing as Emma answers from her internet activity, her twin guesses, the judge decides...`);
  const round = await buildStage({ questions, names: [a.name, b.name], relation: sc.relation, answers, publicLines: a.online, example: true });
  saveStage(round, { asExample: true });
  console.log("Saved twin/stage-data/example.json\n");
}

// A random check months later, for the example: the same people, new questions (none from the joining check).
// The stage takes its "the AI fits the twin" and "the AI fits nothing" cases from here.
if (cmd === "checks") {
  const ex = loadStage({ example: true })?.round;
  if (!ex) { console.log("Make the example first: node twin/stage.mjs example"); process.exit(1); }
  const sc = CAST.scenarios.find((s) => s.id === "friends");
  const [a, b] = [CAST.people[sc.a], CAST.people[sc.b]];
  const used = new Set(ex.questions.map((q) => q.text)), questions = [];
  for (let seed = Number(arg) || 101; questions.length < 8 && seed < 400; seed++)
    for (const q of pickQuestions(sc.relation, { a: a.name, b: b.name }, seed))
      if (!used.has(q.text) && questions.length < 8) { used.add(q.text); questions.push(q); }
  const n = questions.length;
  const side = (me, other, s) => ({ kind: "human", me, other, relation: relationFor(sc.relation, s), questions });
  console.log(`A random check: Emma and Jack answer ${n} new questions, an AI answers as Emma, her twin guesses, the judge decides...`);
  const answers = await Promise.all([side(sc.a, sc.b, "a"), side(sc.b, sc.a, "b")].map((s) =>
    chatJSON({ role: "player", ...playerPrompt(s), validate: cleanAnswers("answers", n), mock: () => mockPlayer(s, n) }).then((r) => r.data)));
  const round = await buildStage({ questions, names: [a.name, b.name], relation: sc.relation, answers, publicLines: a.online, example: true });
  ex.checks = { at: round.at, questions: round.questions, summary: round.summary, models: round.models };
  saveStage(ex, { asExample: true });
  console.log(`Saved the random check into twin/stage-data/example.json (models: ${JSON.stringify(round.models)})\n`);
  // only specific pairs count, for matching and for the twin: a generic answer is no signal
  const specific = (v) => v.pairs.filter((p) => p.kind === "specific").length;
  for (const q of round.questions) console.log(`- ${q.text}\n    Emma ${q.joining.join(" | ")}\n    Jack ${q.vouching.join(" | ")}\n    AI   ${q.impostor.join(" | ")}  (matches Jack: ${specific(q.fake)}, twin hits: ${specific(q.twinFake)})\n    twin ${q.twin.join(" | ")}  (predicted Emma: ${specific(q.twinReal)})`);
  process.exit(0);
}

const s = loadStage();
if (!s) { console.log("No stage round yet: run  node twin/stage.mjs example"); process.exit(0); }
const { round: r, recorded } = s, J = r.people.joining.name, V = r.people.vouching.name;
console.log(`${recorded ? "Recorded round" : "Example round (made-up people)"}: ${J} joins, ${V} vouches. Judged by ${r.models.judges.join(" + ")}${r.models.warning ? ` (${r.models.warning.split(":")[0]})` : ""}.\n`);
const mark = (v) => (v.counts ? "MATCH  " : v.kind === "generic" ? "generic" : "-      ");
r.questions.forEach((q, i) => {
  console.log(`${i + 1}. ${q.text}`);
  console.log(`   ${V.padEnd(16)} ${q.vouching.filter(Boolean).join(" | ")}`);
  console.log(`   ${mark(q.real)} ${J.padEnd(8)} ${q.joining.filter(Boolean).join(" | ")}`);
  console.log(`   ${mark(q.fake)} AI       ${q.impostor.filter(Boolean).join(" | ")}`);
  console.log(`   twin             ${q.twin.filter(Boolean).join(" | ")}   (predicted ${J}: ${q.twinReal.counts ? "yes" : "no"}, the AI: ${q.twinFake.counts ? "yes" : "no"})\n`);
});
const S = r.summary, n = r.questions.length;
console.log(`${J}: ${S.matches.real}/${n} personal matches -> ${S.passes.real ? "joins" : "doesn't pass"}. The AI: ${S.matches.fake}/${n} -> ${S.passes.fake ? "PASSES" : "rejected"}.`);
console.log(`Twin predicted ${J} ${S.twinHits.real}/${n} (${S.checksToFlag.real ? `flag after ${S.checksToFlag.real} checks` : "never flagged"}), the AI ${S.twinHits.fake}/${n} (${S.checksToFlag.fake ? `flagged after ${S.checksToFlag.fake} check(s)` : "never flagged"}).`);
