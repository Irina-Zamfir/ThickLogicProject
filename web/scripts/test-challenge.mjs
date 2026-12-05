// End-to-end test of a join challenge (steps 3-4), playing both people with x-demo-user.
// It WRITES to the database. Run seed_team.sql first so Raisa has no open requests.
//
//   cd web && npm run dev            (in one terminal)
//   node scripts/test-challenge.mjs  (in another)
//
// Optional: BASE=http://localhost:3000 NEWCOMER=RAI-2026 MEMBER=ALI-2026 RELATION=friend
const BASE = process.env.BASE ?? "http://localhost:3000";
const NEWCOMER = process.env.NEWCOMER ?? "RAI-2026";
const MEMBER = process.env.MEMBER ?? "ALI-2026";
const RELATION = process.env.RELATION ?? "friend";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (ok, label) => {
  console.log(`${ok ? "  ok  " : "  FAIL"} ${label}`);
  if (!ok) failures++;
};

async function call(user, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "x-demo-user": user, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

// Similar but messy answers: some overlap, different wording.
const ANSWERS = {
  [NEWCOMER]: [["sarmale", "cozonac", "the burnt plum dumplings"], ["the old radio", "her blue door", "cherry tree"],
               ["the exam", "his new car", "the concert"], ["funny", "stubborn", "kind"], ["mici", "ciorba", "papanasi"]],
  [MEMBER]:   [["cabbage rolls", "plum dumplings she burnt", "mamaliga"], ["cherry tree in the yard", "radio", "the dog"],
               ["the concert", "exams", "the trip"], ["stubborn", "loyal", "funny"], ["ciorba de burta", "mici", "salata"]],
};

console.log(`\n1. ${NEWCOMER} asks ${MEMBER} to vouch`);
const req = await call(NEWCOMER, "POST", "/api/join-requests", { memberPublicId: MEMBER, relation: RELATION });
check(req.status === 201, `request created (${req.status} ${req.data.error ?? ""})`);
if (req.status !== 201) process.exit(1);
const requestId = req.data.request.id;

console.log(`\n2. ${MEMBER} sees it and accepts`);
const inc = await call(MEMBER, "GET", "/api/join-requests/incoming");
check(inc.data.requests?.some((r) => r.id === requestId), "request is in the member's incoming list");
const acc = await call(MEMBER, "POST", `/api/join-requests/${requestId}/accept`);
check(acc.status === 201 && acc.data.challenge?.status === "waiting", `challenge created, waiting (${acc.status})`);
check(acc.data.challenge && !("questions" in acc.data.challenge), "accept does not leak the questions");
const again = await call(MEMBER, "POST", `/api/join-requests/${requestId}/accept`);
check(again.status === 409, `second accept is refused (${again.status})`);
const id = acc.data.challenge.id;

console.log("\n3. both get ready");
await call(NEWCOMER, "POST", `/api/challenges/${id}/ready`);
const early = await call(NEWCOMER, "GET", `/api/challenges/${id}/current`);
check(early.data.phase === "waiting", `still waiting with one person ready (${early.data.phase})`);
const ready = await call(MEMBER, "POST", `/api/challenges/${id}/ready`);
check(ready.data.challenge?.status === "running", `running once both are ready (${ready.data.challenge?.status})`);

console.log("\n4. questions, one at a time");
const seen = new Set();
while (seen.size < 5) {
  const cur = await call(NEWCOMER, "GET", `/api/challenges/${id}/current`);
  if (cur.data.phase === "countdown") { await sleep(cur.data.startsInMs + 100); continue; }
  if (cur.data.phase !== "question") { check(false, `unexpected phase ${cur.data.phase}`); break; }
  const { index, question, secondsLeft } = cur.data;
  if (!seen.has(question.id)) {
    seen.add(question.id);
    check(!("ai_guesses" in cur.data) && !("questions" in cur.data), `Q${index + 1} only (${secondsLeft}s left): ${question.text}`);
    for (const user of [NEWCOMER, MEMBER]) {
      const r = await call(user, "POST", `/api/challenges/${id}/answers`, { questionId: question.id, answers: ANSWERS[user][index] });
      check(r.status === 200, `  ${user} answered (${r.status} ${r.data.error ?? ""})`);
    }
  }
  if (seen.size === 5) break;
  await sleep(Math.max(0, secondsLeft * 1000) + 300); // wait for the next window
}

console.log("\n5. result");
let done;
for (let i = 0; i < 60; i++) {
  const cur = await call(MEMBER, "GET", `/api/challenges/${id}/current`);
  if (cur.data.phase === "done") { done = cur.data; break; }
  await sleep(1000);
}
check(!!done, "challenge finished and was scored");
if (done) {
  console.log(`  outcome: ${done.status}, score: ${done.score}`);
  if (done.result?.error) console.log(`  note: ${done.result.error} (no AI key configured: expected without one)`);
  for (const r of done.result?.reasons ?? []) console.log(`  - ${r}`);
}
const late = await call(NEWCOMER, "POST", `/api/challenges/${id}/answers`, { questionId: [...seen][0], answers: ["x", "y", "z"] });
check(late.status === 409, `answers after the end are refused (${late.status})`);

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
