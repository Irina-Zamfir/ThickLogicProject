// Run Memory Pairs on your own computer: the page, the server logic, data in a local file.
//   node collect-aws/local.mjs          then open http://localhost:8787
// Data: collect-aws/.local-data.json (gitignored). Delete it to start over from the demo network.
// Demo network: collect-aws/demo-data.json (in git). A fresh copy of the repo starts with it, so
// everyone sees the same people and vouches. To update it from your current data:
//   node collect-aws/local.mjs --save-demo
// Only reachable from this computer (listens on 127.0.0.1).
import { createServer } from "node:http";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ApiError, createApi } from "./lambda/handler.mjs";

const PORT = Number(process.env.PORT || 8787);
const here = (f) => new URL(f, import.meta.url);
const DATA = here("./.local-data.json");
const DEMO = here("./demo-data.json");
const KEY_FILE = here("./.local-admin-key");

const bank = JSON.parse(readFileSync(here("../question-bank.json"), "utf8"));
const page = () => readFileSync(here("./template.html"), "utf8").replace("/*API*/", "/api");

// --save-demo: copy the current network into demo-data.json (without old hidden mock items), then stop.
if (process.argv.includes("--save-demo")) {
  const all = JSON.parse(readFileSync(DATA, "utf8"));
  const kept = Object.fromEntries(Object.entries(all).filter(([, v]) => !v.sample));
  writeFileSync(DEMO, JSON.stringify(kept, null, 2) + "\n");
  console.log(`Saved ${Object.keys(kept).length} items to collect-aws/demo-data.json. Commit it to share the network.`);
  process.exit(0);
}
// First run on this computer: start from the demo network.
if (!existsSync(DATA) && existsSync(DEMO)) copyFileSync(DEMO, DATA);
// The database is one JSON file. It's saved after every change, so the network survives restarts.
// Saving writes a temp file and renames it over the old one, so a crash mid-save can't corrupt it.
const items = new Map(existsSync(DATA) ? Object.entries(JSON.parse(readFileSync(DATA, "utf8"))) : []);
const save = () => {
  const tmp = new URL("./.local-data.json.tmp", import.meta.url);
  writeFileSync(tmp, JSON.stringify(Object.fromEntries(items), null, 2));
  renameSync(tmp, DATA);
};
// A copy of the data each time the site starts, in collect-aws/.local-backups (the last 20 are kept).
const BACKUPS = here("./.local-backups/");
if (existsSync(DATA)) {
  mkdirSync(BACKUPS, { recursive: true });
  copyFileSync(DATA, new URL(`data-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, BACKUPS));
  const old = readdirSync(BACKUPS).filter((f) => f.startsWith("data-")).sort().slice(0, -20);
  for (const f of old) rmSync(new URL(f, BACKUPS));
}
const store = {
  async get(pk) { return items.has(pk) ? structuredClone(items.get(pk)) : null; },
  async put(item, { unique } = {}) {
    if (unique && items.has(item.pk)) throw Object.assign(new Error("exists"), { code: "exists" });
    items.set(item.pk, structuredClone(item)); save();
  },
  async delete(pk) { items.delete(pk); save(); },
  async setFields(pk, f) { items.set(pk, { ...items.get(pk), ...f }); save(); },
  async bump(pk) { items.set(pk, { pk, v: (items.get(pk)?.v ?? 0) + 1 }); save(); },
  async scan(prefix = "") { return [...items.values()].filter((i) => i.pk.startsWith(prefix)).map((i) => structuredClone(i)); },
};

if (!existsSync(KEY_FILE)) writeFileSync(KEY_FILE, randomBytes(12).toString("base64url"));
const adminKey = readFileSync(KEY_FILE, "utf8").trim();
// The Claude key comes from the project's .env (like npm run test:live). Its value is never printed.
try { process.loadEnvFile(new URL("../../.env", import.meta.url)); } catch {}
let scorer = null, impostor = null, agent = null, scoringNote = "off (no Claude key found in .env)";
try {
  const { createClaudeLLM, readClaudeKey, scorePair, impostorAnswers, agentAnswers } = await import("./lambda/verification.mjs");
  if (readClaudeKey()) { const llm = createClaudeLLM(); scorer = (input) => scorePair(input, llm);
    if (impostorAnswers) impostor = (input) => impostorAnswers(input, llm);
    if (agentAnswers) agent = (input) => agentAnswers(input, llm); scoringNote = `on (${llm.model}, 2 calls per pair once both answered)`; }
} catch { scoringNote = "off (run: python collect-aws/build.py, to bundle the scorer)"; }
// AI agents demo: who the agents pretend to be (demo-agents.json) and the network to reset to.
const readJson = (u) => (existsSync(u) ? JSON.parse(readFileSync(u, "utf8")) : null);
const cast = readJson(here("./demo-agents.json"));
// Fake-Irina knows Irina's online presence from impostor-agent/dossier/public.md (git-ignored), if filled in.
if (cast?.fakeIrina?.publicFile) {
  const f = here(cast.fakeIrina.publicFile);
  if (existsSync(f)) { cast.fakeIrina.public = readFileSync(f, "utf8").trim(); cast.fakeIrina.fromDossier = true; }
}
const api = createApi({ store, bank, adminKey, scorer, impostor, agent, cast, demoData: readJson(DEMO) }); // no PIN locally

createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type }); res.end(body); };
  if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/#") || req.url === "/index.html")) {
    return send(200, "text/html; charset=utf-8", page()); // re-read each time: edit template.html, reload
  }
  if (req.method === "POST" && req.url === "/api") {
    let raw = "";
    for await (const chunk of req) { raw += chunk; if (raw.length > 20_000) return send(413, "application/json", '{"ok":false,"error":"Too much data."}'); }
    try {
      return send(200, "application/json", JSON.stringify({ ok: true, ...(await api(JSON.parse(raw))) }));
    } catch (e) {
      if (e instanceof ApiError) return send(e.status, "application/json", JSON.stringify({ ok: false, code: e.code, error: e.message }));
      console.error(e);
      return send(500, "application/json", '{"ok":false,"error":"Server error."}');
    }
  }
  send(404, "text/plain", "Not found");
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Memory Pairs running locally:
  people:  http://localhost:${PORT}
  you:     http://localhost:${PORT}/#admin
  admin key: ${adminKey}   (also in collect-aws/.local-admin-key)
  data:      collect-aws/.local-data.json  (saved on every change; delete it to start over)
  backups:   collect-aws/.local-backups/   (one per start, last 20 kept)
  scoring:   ${scoringNote}
Press Ctrl+C to stop.`);
});
