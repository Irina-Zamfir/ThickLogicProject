// Tests the judge on hand-labelled cases (twin/live/judge-cases.json), as it's set in twin/.env.
//   node twin/judge-eval.mjs        3 runs, cases shuffled and mixed into batches like a real check
//   node twin/judge-eval.mjs 5 15   5 runs, 15 comparisons per call
// "Counts" = the judge called it a specific match. A case labelled specific should count; generic or none shouldn't.
// The holdout cases were written after the prompt was settled: if they score much worse, the prompt is overfitted.
import { readFileSync } from "node:fs";
import { judge } from "./live/judge.mjs";
import { publicConfig } from "./live/config.mjs";
import { makeRng } from "./core/rng.mjs";

const file = JSON.parse(readFileSync(new URL("./live/judge-cases.json", import.meta.url), "utf8"));
const cases = [...file.cases.map((c) => ({ ...c, set: "main" })), ...file.holdout.map((c) => ({ ...c, set: "holdout" }))];
const runs = Number(process.argv[2]) || 3, chunk = Number(process.argv[3]) || 15;
const j = publicConfig().judge;
console.log(`Judge: ${j.provider} ${j.model}${j.problem ? `  ! ${j.problem}` : ""}. ${file.cases.length} main + ${file.holdout.length} holdout cases, ${runs} runs, ${chunk} per call.\n`);

const tally = new Map(cases.map((c) => [c.id, { c, counts: 0, kinds: [] }]));
const score = { main: { right: 0, fp: 0, fn: 0 }, holdout: { right: 0, fp: 0, fn: 0 } };
for (let run = 0; run < runs; run++) {
  const rng = makeRng(run + 1), order = [...cases];
  for (let i = order.length - 1; i > 0; i--) { const k = rng.int(i + 1); [order[i], order[k]] = [order[k], order[i]]; }
  // swap the sides of half the cases: A and B shouldn't matter
  const comps = order.map((c, i) => (i % 2 ? { question: c.q, a: c.b, b: c.a, who: c.who && [c.who[1], c.who[0]] } : { question: c.q, a: c.a, b: c.b, who: c.who }));
  const { verdicts, ms, models, disputes, warning } = await judge(comps, { chunk });
  if (run === 0) console.log(`judges: ${models.join(" + ")}${models.length > 1 ? ", referee on disagreements" : ""}${warning ? `  ! ${warning}` : ""}`);
  const line = { main: { right: 0, n: 0 }, holdout: { right: 0, n: 0 } };
  verdicts.forEach((v, i) => {
    const c = order[i], t = tally.get(c.id), s = score[c.set], want = c.expect === "specific";
    t.kinds.push(v.kind ?? "none"); if (v.counts) t.counts++;
    line[c.set].n++;
    if (v.counts === want) { s.right++; line[c.set].right++; } else if (v.counts) s.fp++; else s.fn++;
  });
  console.log(`run ${run + 1}: main ${line.main.right}/${line.main.n}, holdout ${line.holdout.right}/${line.holdout.n}   ${disputes} disputes   ${(ms / 1000).toFixed(1)}s`);
}

console.log("");
for (const [set, s] of Object.entries(score)) {
  const n = cases.filter((c) => c.set === set).length * runs;
  console.log(`${set.padEnd(8)} ${s.right}/${n} right (${((s.right / n) * 100).toFixed(0)}%): ${s.fp} false matches, ${s.fn} missed`);
}
const wrong = [...tally.values()].filter((t) => t.counts !== (t.c.expect === "specific" ? runs : 0));
if (wrong.length) {
  console.log("\nCases it got wrong at least once:");
  for (const t of wrong) console.log(`  ${t.c.id.padEnd(15)}${t.c.set.padEnd(8)} expected ${t.c.expect.padEnd(9)} judged ${t.kinds.join(", ")}   (${t.c.why})`);
}
