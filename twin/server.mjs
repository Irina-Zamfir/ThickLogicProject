// Twin check: Alin's side project, separate from Memory Pairs (it copies its look, not its code).
//   node twin/server.mjs        then open http://localhost:8790
// Only reachable from this computer (listens on 127.0.0.1). Re-reads page.html and core/*.mjs on every
// request, so editing them only needs a reload (changes to live/*.mjs or twin/.env need a restart).
//   GET  /api/live/config   which AI answers each role (no keys) and the scenarios
//   POST /api/live/check    {"scenario": "friends"}: runs one live check (see twin/live/)
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { SCENARIOS, runCheck } from "./live/check.mjs";
import { publicConfig } from "./live/config.mjs";
import { CAST } from "./live/prompts.mjs";

const PORT = Number(process.env.PORT || 8790);
const here = (f) => new URL(f, import.meta.url);
let busy = false; // one live check at a time: free tiers have small rate limits

createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  const json = (status, data) => send(status, "application/json; charset=utf-8", JSON.stringify(data));
  const url = new URL(req.url, "http://localhost");

  if (url.pathname === "/api/live/config" && req.method === "GET") {
    const people = Object.fromEntries(Object.entries(CAST.people).map(([id, p]) => [id, p.name]));
    return json(200, { config: publicConfig(), scenarios: SCENARIOS, people });
  }
  if (url.pathname === "/api/live/check" && req.method === "POST") {
    // the page is served from this same address; refuse requests sent from other sites
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return json(403, { error: "Forbidden" });
    if (busy) return json(429, { error: "A check is already running." });
    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 10_000) return json(413, { error: "Too large" }); }
    let id;
    try { id = JSON.parse(body || "{}").scenario; } catch { return json(400, { error: "Send JSON: {\"scenario\": \"friends\"}" }); }
    if (!SCENARIOS.some((s) => s.id === id)) return json(400, { error: `Unknown scenario. Try: ${SCENARIOS.map((s) => s.id).join(", ")}` });
    busy = true;
    try { return json(200, await runCheck(id)); }
    catch (e) { return json(502, { error: e.message }); }
    finally { busy = false; }
  }

  if (req.method !== "GET") return send(405, "text/plain", "Method not allowed");
  if (url.pathname === "/" || url.pathname === "/index.html") return send(200, "text/html; charset=utf-8", readFileSync(here("./page.html")));
  const m = url.pathname.match(/^\/core\/([a-z]+\.mjs)$/);
  if (m && existsSync(here(`./core/${m[1]}`))) return send(200, "text/javascript; charset=utf-8", readFileSync(here(`./core/${m[1]}`)));
  send(404, "text/plain", "Not found");
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Twin check running locally: http://localhost:${PORT}\nPress Ctrl+C to stop.`);
});
