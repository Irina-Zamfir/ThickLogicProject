// Live twin checks: AI models play the people, the twins and the judge (see twin/live/).
//   node twin/check.mjs                  list the scenarios and which AI answers each role
//   node twin/check.mjs friends          one check, printed question by question
//   node twin/check.mjs agent --times 3  the same scenario 3 times (new questions each time)
//   node twin/check.mjs measure 3        every scenario 3 times: estimates a, b, c, d for the simulation
// Settings come from twin/.env (see twin/.env.example). Without one, everything runs on "mock".
// Each check is saved as JSON in twin/runs/ (git-ignored).
import { SCENARIOS, measure, runCheck } from "./live/check.mjs";
import { publicConfig } from "./live/config.mjs";
import { CAST } from "./live/prompts.mjs";
import { DEFAULTS, caseOf, threshold } from "./core/score.mjs";

const args = process.argv.slice(2);
const flag = (name, dflt) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : dflt; };
const name = (id) => CAST.people[id].name;
const first = (id) => name(id).split(" ")[0];
const pct = (v) => (v == null ? "  -" : `${Math.round(v * 100)}%`.padStart(4));

function printConfig() {
  const cfg = publicConfig();
  console.log("Who answers:");
  for (const [role, c] of Object.entries(cfg)) {
    console.log(`  ${role.padEnd(7)}${c.provider}${c.provider === "mock" ? "" : `  ${c.model ?? "(no model)"}`}${c.problem ? `   ! ${c.problem}` : ""}`);
  }
  return Object.values(cfg).every((c) => !c.problem);
}

function printCheck(r) {
  const sc = r.scenario, tau = threshold(DEFAULTS);
  console.log(`\n${sc.id}: ${name(sc.a)} (${sc.kindA}) and ${name(sc.b)} (${sc.kindB}), ${sc.relation}${sc.real ? "" : "   [should not pass]"}`);
  r.questions.forEach((q, i) => {
    const row = r.rows[i];
    console.log(`\n  ${i + 1}. ${q.text}`);
    console.log(`     ${first(sc.a).padEnd(8)}${r.answersA[i].filter(Boolean).join(" | ")}`);
    console.log(`     ${first(sc.b).padEnd(8)}${r.answersB[i].filter(Boolean).join(" | ")}`);
    console.log(`     twin A  ${r.twinA[i].filter(Boolean).join(" | ")}`);
    console.log(`     twin B  ${r.twinB[i].filter(Boolean).join(" | ")}`);
    const why = (p) => (p ? ` ("${p[0]}" = "${p[1]}")` : "");
    const said = (counts, kind, pair, yes, no) => (counts ? `${yes}${why(pair)}` : kind === "generic" ? `${no}, generic${why(pair)}` : no);
    console.log(`     ${said(row.m, row.kind?.m, row.why?.m, "MATCH", "no match")}; twin A ${said(row.p1, null, row.why?.pA, "hit", "miss")}; twin B ${said(row.p2, null, row.why?.pB, "hit", "miss")}   -> A: ${caseOf(row.m, row.p1)}, B: ${caseOf(row.m, row.p2)}`);
  });
  const side = (label, p) => `${label}: partner ${p.partner >= 0 ? "+" : ""}${p.partner.toFixed(2)}, twin ${p.twin >= 0 ? "+" : ""}${p.twin.toFixed(2)}`;
  console.log(`\n  ${side(first(sc.a), r.pointsA)}   ${side(first(sc.b), r.pointsB)}   (proof needs ${tau.toFixed(2)} in total, over several checks; twin ≤ -${tau.toFixed(2)} means AI)`);
  console.log(`  ${(r.ms.total / 1000).toFixed(1)}s; judges ${r.judges.models.join(" + ")}${r.judges.disputes ? `, ${r.judges.disputes} disputes settled by the referee` : ""}${r.judges.warning ? `  ! ${r.judges.warning}` : ""}`);
}

async function main() {
  const [cmd, n] = args;
  if (!cmd || cmd === "list" || cmd === "help") {
    console.log("Scenarios:");
    for (const s of SCENARIOS) console.log(`  ${s.id.padEnd(10)}${name(s.a)} (${s.kindA}) + ${name(s.b)} (${s.kindB}), ${s.relation}${s.real ? "" : "   [should not pass]"}`);
    console.log("\nnode twin/check.mjs <scenario> [--times N]   |   node twin/check.mjs measure [rounds]\n");
    printConfig();
    return;
  }
  if (!printConfig()) process.exit(1);

  if (cmd === "measure") {
    const rounds = Number(n) || 3;
    console.log(`\nMeasuring: ${SCENARIOS.length} scenarios × ${rounds} rounds = ${SCENARIOS.length * rounds} checks, 5 AI calls each.`);
    if (Object.values(publicConfig()).some((c) => c.provider === "mock")) console.log("(Some roles are on mock: their answers are word-picking, so these numbers only test the plumbing.)");
    console.log("");
    const res = await measure(rounds, {
      onCheck: (r, err, sc) => {
        if (err) return console.log(`  ${sc.id.padEnd(14)}FAILED  ${err.message}`);
        const m = r.rows.filter((x) => x.m).length, p1 = r.rows.filter((x) => x.p1).length, p2 = r.rows.filter((x) => x.p2).length;
        console.log(`  ${r.scenario.id.padEnd(14)}match ${m}/5   twin A ${p1}/5   twin B ${p2}/5   ${(r.ms.total / 1000).toFixed(1)}s${r.judges.warning ? `   (${r.judges.models.length === 1 ? "one judge" : "no referee"})` : ""}`);
      },
    });
    const R = res.raw;
    console.log(`\n  a  real people match            ${pct(R.a.rate)}  (${R.a.yes}/${R.a.n})   simulation assumes ${pct(DEFAULTS.a)}`);
    console.log(`  b  twin predicts a real person  ${pct(R.b.rate)}  (${R.b.yes}/${R.b.n})   simulation assumes ${pct(DEFAULTS.b)}`);
    console.log(`  c  AI/stranger matches a person ${pct(R.c.rate)}  (${R.c.yes}/${R.c.n})   simulation assumes ${pct(DEFAULTS.c)}`);
    console.log(`  d  twin predicts the AI         ${pct(R.d.rate)}  (${R.d.yes}/${R.d.n})   simulation assumes ${pct(DEFAULTS.d)}`);
    console.log(`  farm pairs match each other     ${pct(res.farm.match)}   farm twins hit ${pct(res.farm.twin)}   (the network part handles these)`);
    const O = res.other, S = res.separation, f = (v) => (v == null ? "-" : v.toFixed(2));
    console.log(`\n  Rule: only specific matches count, with the partner and with the twin (a generic answer is no signal).`);
    console.log(`  Counting generic matches too: a ${pct(O.a.rate)}, b ${pct(O.b.rate)}, c ${pct(O.c.rate)}, d ${pct(O.d.rate)}`);
    console.log(`  How well one question separates people from AI (log-ratio, bigger is better):`);
    console.log(`    matching   specific only ${f(S.match.specific)}   with generic ${f(S.match.any)}`);
    console.log(`    twin test  specific only ${f(S.twin.specific)}   with generic ${f(S.twin.any)}`);
    const e = res.estimates;
    if (e.a != null && e.c != null && e.a <= e.c) console.log("\n  ! a is not above c: matching doesn't separate people from AI here. Check the judge and the prompts.");
    if (e.b != null && e.d != null && e.d <= e.b) console.log("  ! d is not above b: the twin doesn't recognise the AI here.");
    if (res.simCommand) console.log(`\n  Try these numbers in the simulation:\n    ${res.simCommand}`);
    if (res.errors.length) console.log(`\n  ${res.errors.length} checks failed.`);
    return;
  }

  const times = Number(flag("times", 1)) || 1;
  for (let i = 0; i < times; i++) printCheck(await runCheck(cmd, { seed: Number(flag("seed", 0)) + i || undefined }));
}

main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
