// Twin check: Alin's side project, separate from Memory Pairs (it copies its look, not its code).
//   node twin/server.mjs        then open http://localhost:8790
// Only reachable from this computer (listens on 127.0.0.1). Re-reads page.html and core/*.mjs on every
// request, so editing them only needs a reload (changes to live/*.mjs or twin/.env need a restart).
//   GET  /api/live/config     which AI answers each role (no keys) and the scenarios
//   POST /api/live/check      {"scenario": "friends"}: one live check between made-up people
//   GET  /api/duel/profile    your profile (twin/me.json, or the example) and the AI people
//   PUT  /api/duel/profile    save your profile to twin/me.json
//   POST /api/duel/start      questions; the AI people and your twin start answering
//   POST /api/duel/finish     {"id", "answers": [[...3], x5]}: the judge's verdict
//   GET  /demo                the interactive demo: play a made-up person (as them or as an impostor), or check two real people
//   GET  /api/demo/options, POST /api/demo/start {"pair","side","mode","check"}, POST /api/demo/finish {"id","answers"}
//   POST /api/demo/pair/start {"names":[a,b],"relation","online":[[...],[...]],"check"}, POST /api/demo/pair/finish {"id","answers":[A,B]}
//   check: "first" (the first person is joining and has no twin yet) or "random" (a later check; everyone has a twin)
//   GET  /stage               the stage demo: a saved, judged round revealed question by question (no AI calls)
//   GET  /api/stage[?example] the recorded round (or the example), POST /api/stage/save {"id","public"} records one
//   POST /api/stage/live[?rehearse] the live slide: deals 3 questions (twin/me.json's person joins, their partner
//                             vouches; ?rehearse deals others from the bank); the AI posing as the joiner starts answering all three at once
//   GET  /api/stage/live/status?id  whether the AI has answered yet: "answering", "answered" or "failed"
//   POST /api/stage/live/judge {"id","question","joining","vouching","room"}: the judge's verdicts (exact match if the AI is down)
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { SCENARIOS, runCheck } from "./live/check.mjs";
import { publicConfig } from "./live/config.mjs";
import { CAST } from "./live/prompts.mjs";
import { RELATIONS, finishDuel, getDuel, loadProfile, roster, saveProfile, startDuel } from "./live/duel.mjs";
import { demoOptions, finishDemo, finishPair, finishedPair, startDemo, startPair } from "./live/demo.mjs";
import { buildStage, judgeLive, liveStatus, loadStage, saveStage, startLive } from "./live/stage.mjs";

const PORT = Number(process.env.PORT || 8790);
const here = (f) => new URL(f, import.meta.url);
let busy = false; // one live check at a time: free tiers have small rate limits

function profileView() {
  const { profile, example } = loadProfile();
  const people = roster(profile).map(({ name, label, knows, control, custom }) => ({ name, label, knows, control: Boolean(control), custom: Boolean(custom) }));
  return { profile, example, people, relations: RELATIONS, config: publicConfig() };
}

createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  const json = (status, data) => send(status, "application/json; charset=utf-8", JSON.stringify(data));
  const url = new URL(req.url, "http://localhost");
  const api = url.pathname.startsWith("/api/");

  // only answer to this computer's own names (stops other sites reaching it through DNS tricks),
  // and refuse writes sent from other sites
  if (api && !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "")) return json(403, { error: "Forbidden" });
  if (api && req.method !== "GET") {
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return json(403, { error: "Forbidden" });
  }
  const readBody = async () => {
    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 100_000) throw Object.assign(new Error("Too large"), { status: 413 }); }
    try { return JSON.parse(body || "{}"); } catch { throw Object.assign(new Error("Send JSON."), { status: 400 }); }
  };

  try {
    if (url.pathname === "/api/live/config" && req.method === "GET") {
      const people = Object.fromEntries(Object.entries(CAST.people).map(([id, p]) => [id, p.name]));
      return json(200, { config: publicConfig(), scenarios: SCENARIOS, people });
    }
    if (url.pathname === "/api/live/check" && req.method === "POST") {
      const { scenario: id } = await readBody();
      if (!SCENARIOS.some((s) => s.id === id)) return json(400, { error: `Unknown scenario. Try: ${SCENARIOS.map((s) => s.id).join(", ")}` });
      if (busy) return json(429, { error: "A check is already running." });
      busy = true;
      try { return json(200, await runCheck(id)); }
      catch (e) { return json(502, { error: e.message }); }
      finally { busy = false; }
    }
    if (url.pathname === "/api/demo/options" && req.method === "GET") {
      const problem = Object.values(publicConfig()).find((c) => c.problem)?.problem;
      return json(200, { ...demoOptions(), config: publicConfig(), problem });
    }
    if (/^\/api\/demo\/(pair\/)?start$/.test(url.pathname) && req.method === "POST") {
      const problem = Object.values(publicConfig()).find((c) => c.problem)?.problem;
      if (problem) return json(400, { error: problem });
      const body = await readBody();
      try { return json(200, url.pathname.includes("/pair/") ? startPair(body) : startDemo({ pair: body.pair, side: body.side, mode: body.mode, check: body.check })); }
      catch (e) { return json(e.status ?? 400, { error: e.message }); }
    }
    if (/^\/api\/demo\/(pair\/)?finish$/.test(url.pathname) && req.method === "POST") {
      const { id, answers } = await readBody();
      try { return json(200, await (url.pathname.includes("/pair/") ? finishPair : finishDemo)(id, answers)); }
      catch (e) { return json(e.status ?? 502, { error: e.message }); }
    }
    if (url.pathname === "/api/stage" && req.method === "GET") {
      const s = loadStage({ example: url.searchParams.has("example") });
      return s ? json(200, s) : json(404, { error: "No stage round yet: run  node twin/stage.mjs example" });
    }
    if (url.pathname === "/api/stage/save" && req.method === "POST") {
      const { id, public: pub } = await readBody();
      const f = finishedPair(id);
      if (!f) return json(404, { error: "That round is gone (rounds are kept for an hour). Play a new one." });
      const publicLines = String(pub ?? "").split("\n").map((x) => x.trim().slice(0, 200)).filter(Boolean).slice(0, 30);
      if (publicLines.length < 2) return json(400, { error: `Paste a few lines of what's public about ${f.names[0]}: the AI impostor gets only this.` });
      if (busy) return json(429, { error: "Something else is running. Try again in a moment." });
      busy = true;
      try { const round = await buildStage({ ...f, publicLines }); saveStage(round); return json(200, { ok: true, summary: round.summary }); }
      catch (e) { return json(502, { error: e.message }); }
      finally { busy = false; }
    }
    if (url.pathname === "/api/stage/live" && req.method === "POST") {
      try { const { profile, example } = loadProfile(); return json(200, startLive({ profile, example, rehearse: url.searchParams.has("rehearse") })); }
      catch (e) { return json(400, { error: e.message }); }
    }
    if (url.pathname === "/api/stage/live/status" && req.method === "GET") return json(200, liveStatus(url.searchParams.get("id")));
    if (url.pathname === "/api/stage/live/judge" && req.method === "POST") {
      const { id, ...answers } = await readBody();
      try { return json(200, await judgeLive(id, answers)); }
      catch (e) { return json(400, { error: e.message }); }
    }
    if (url.pathname === "/api/duel/profile" && req.method === "GET") return json(200, profileView());
    if (url.pathname === "/api/duel/profile" && req.method === "PUT") {
      try { saveProfile(await readBody()); } catch (e) { return json(e.status ?? 400, { error: e.message }); }
      return json(200, profileView());
    }
    if (url.pathname === "/api/duel/start" && req.method === "POST") {
      const problem = Object.values(publicConfig()).find((c) => c.problem)?.problem;
      if (problem) return json(400, { error: problem });
      const d = startDuel({ profile: loadProfile().profile });
      return json(200, { id: d.id, questions: d.questions, people: d.people.map((p) => ({ name: p.name, label: p.label })) });
    }
    if (url.pathname === "/api/duel/finish" && req.method === "POST") {
      const { id, answers } = await readBody();
      const d = getDuel(id);
      if (!d) return json(404, { error: "That round expired. Start a new one." });
      try { return json(200, await finishDuel(d, answers)); }
      catch (e) { return json(502, { error: e.message }); }
    }
  } catch (e) {
    return json(e.status ?? 500, { error: e.message });
  }

  if (api) return json(404, { error: "Not found" });
  if (req.method !== "GET") return send(405, "text/plain", "Method not allowed");
  if (url.pathname === "/" || url.pathname === "/index.html") return send(200, "text/html; charset=utf-8", readFileSync(here("./page.html")));
  if (url.pathname === "/demo") return send(200, "text/html; charset=utf-8", readFileSync(here("./demo.html")));
  if (url.pathname === "/stage") return send(200, "text/html; charset=utf-8", readFileSync(here("./stage.html")));
  const m = url.pathname.match(/^\/core\/([a-z]+\.mjs)$/);
  if (m && existsSync(here(`./core/${m[1]}`))) return send(200, "text/javascript; charset=utf-8", readFileSync(here(`./core/${m[1]}`)));
  send(404, "text/plain", "Not found");
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Twin check running locally: http://localhost:${PORT}\nPress Ctrl+C to stop.`);
});
