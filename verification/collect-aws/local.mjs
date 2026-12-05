// Run Memory Pairs on your own computer, no AWS: same page, same server logic, data in a local file.
//   node collect-aws/local.mjs          then open http://localhost:8787
// Data: collect-aws/.local-data.json (gitignored). Delete it to start over.
// Only reachable from this computer (listens on 127.0.0.1).
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { ApiError, createApi } from "./lambda/handler.mjs";

const PORT = Number(process.env.PORT || 8787);
const here = (f) => new URL(f, import.meta.url);
const DATA = here("./.local-data.json");
const KEY_FILE = here("./.local-admin-key");

const bank = JSON.parse(readFileSync(here("../question-bank.json"), "utf8"));
const page = () => readFileSync(here("./template.html"), "utf8").replace("/*API*/", "/api");

const items = new Map(existsSync(DATA) ? Object.entries(JSON.parse(readFileSync(DATA, "utf8"))) : []);
const save = () => writeFileSync(DATA, JSON.stringify(Object.fromEntries(items), null, 2));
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
let scorer = null, scoringNote = "off (no Claude key found in .env)";
try {
  const { createClaudeLLM, readClaudeKey, scorePair } = await import("./lambda/verification.mjs");
  if (readClaudeKey()) { const llm = createClaudeLLM(); scorer = (input) => scorePair(input, llm); scoringNote = `on (${llm.model}, 2 calls per pair once both answered)`; }
} catch { scoringNote = "off (run: python collect-aws/build.py, to bundle the scorer)"; }
const api = createApi({ store, bank, adminKey, scorer }); // no PIN locally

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
  data:      collect-aws/.local-data.json  (delete it to start over)
  scoring:   ${scoringNote}
Press Ctrl+C to stop.`);
});
