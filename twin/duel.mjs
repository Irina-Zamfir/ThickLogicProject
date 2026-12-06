// You vs AI, in the terminal: you answer 5 questions about you and your partner, while AI people
// (made from prompts) pretend to be your partner and try to give the same answers. Your profile is
// twin/me.json (copy twin/me.example.json; git-ignored). The page has the same thing, under "You vs AI".
//   node twin/duel.mjs            play
//   node twin/duel.mjs people     who will try to pass, and what each one knows
//   node twin/duel.mjs models     the models your provider offers (to pick TWIN_*_MODEL in twin/.env)
import { createInterface } from "node:readline/promises";
import { finishDuel, loadProfile, roster, startDuel } from "./live/duel.mjs";
import { publicConfig } from "./live/config.mjs";
import { listModels } from "./live/llm.mjs";

const cmd = process.argv[2];
const { profile, example } = loadProfile();

function showConfig() {
  for (const [role, c] of Object.entries(publicConfig())) console.log(`  ${role.padEnd(7)}${c.provider}${c.provider === "mock" ? "" : `  ${c.model ?? ""}`}${c.problem ? `   ! ${c.problem}` : ""}`);
  return Object.values(publicConfig()).every((c) => !c.problem);
}

async function main() {
  if (example) console.log("Using twin/me.example.json (a made-up person). Copy it to twin/me.json and write it about yourself.\n");
  if (cmd === "models") {
    for (const role of ["player", "judge"]) { console.log(`${role}:`); (await listModels(role)).forEach((m) => console.log(`  ${m}`)); }
    return;
  }
  if (cmd === "people") {
    for (const p of roster(profile)) console.log(`  ${p.name.padEnd(26)}${p.label}   knows: ${p.knows.join(", ") || "nothing"}`);
    return;
  }
  console.log("Who answers:");
  if (!showConfig()) process.exit(1);

  const duel = startDuel({ profile });
  console.log(`\nYou are ${profile.name}. ${duel.people.length} AI people are pretending to be ${profile.partner.name} (your ${profile.partner.relation.replace("_", " ")}).`);
  console.log("They are answering now. Give up to 3 short answers per question, separated by commas.\n");
  const rl = createInterface({ input: process.stdin });
  const lines = rl[Symbol.asyncIterator](); // buffers lines, so pasted or piped answers aren't lost
  const yours = [];
  for (const [i, q] of duel.questions.entries()) {
    process.stdout.write(`${i + 1}. ${q.text}\n   > `);
    const { value = "", done } = await lines.next();
    if (done) process.stdout.write("\n");
    yours.push(value.split(",").map((s) => s.trim()));
  }
  rl.close();
  console.log("\nJudging...");
  const r = await finishDuel(duel, yours);

  r.questions.forEach((q, i) => {
    console.log(`\n${i + 1}. ${q.text}\n   ${"you".padEnd(14)}${r.yours[i].filter(Boolean).join(" | ")}\n   ${"your twin".padEnd(14)}${r.twin.guesses[i].join(" | ")}${r.twin.hits[i] ? "   <- predicted you" : ""}`);
    for (const p of r.people) {
      const row = p.rows[i];
      const note = row.m ? `   <- MATCH ("${row.pair[0]}" = "${row.pair[1]}")${row.knowable ? ", your twin knew it too" : ""}` : row.kind === "generic" ? `   (generic, doesn't count: "${row.pair[0]}" = "${row.pair[1]}")` : "";
      console.log(`   ${p.name.slice(0, 13).padEnd(14)}${p.answers[i].join(" | ")}${note}`);
    }
  });
  console.log(`\nWho passed (one check, ${r.tau.toFixed(2)} points needed):`);
  for (const p of r.people) {
    const word = p.control ? (p.verdict === "passes" ? "passes (good: this is the control)" : `${p.verdict} (the control should pass)`) : p.verdict === "passes" ? "PASSES as your partner" : p.verdict;
    console.log(`  ${p.name.padEnd(26)}${p.matches}/5 matches${p.knowable ? ` (${p.knowable} findable online)` : ""}   ${p.points >= 0 ? "+" : ""}${p.points.toFixed(2)}   ${word}`);
  }
  console.log(`\nYour twin predicted you on ${r.twin.count}/5: twin half ${r.twin.points >= 0 ? "+" : ""}${r.twin.points.toFixed(2)}${r.twin.points <= -r.tau ? "   ! that would flag you as an AI" : " (fine: you're not predictable from your phone)"}`);
  if (r.failed.length) console.log(`\n${r.failed.length} AI people failed to answer: ${r.failed.map((f) => `${f.name} (${f.error})`).join("; ")}`);
  console.log(`\n${(r.ms / 1000).toFixed(0)}s, saved in twin/runs/.`);
}

main().catch((e) => { console.error(`\n${e.message}`); process.exit(1); });
