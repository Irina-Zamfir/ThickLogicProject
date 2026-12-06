// Stage demo: the whole pitch in one browser tab, with the live check built in.
//   node stage/server.mjs     then open http://localhost:8800 on the laptop (the projector),
//                             and the two phone links it prints on the two phones (same Wi-Fi or a phone hotspot).
// The presenter page and its controls only answer this computer. Phones need the key in their link, and only
// ever see their own questions and answers. HOST=127.0.0.1 keeps it off the network (no phones).
//   GET  /                      presenter (this computer only)
//   GET  /p/a?k=KEY, /p/b?k=KEY the two phones
//   GET  /api/events            live state (server-sent events): ?role=presenter, or ?role=a|b&k=KEY
//   POST /api/round/new|start|finish|replay|reset   presenter controls
//   POST /api/answer            {seat, k, answers, final}: a phone's answers
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { Stage } from "./round.mjs";

const PORT = Number(process.env.PORT || 8800);
const HOST = process.env.HOST || "0.0.0.0";
const here = (f) => new URL(f, import.meta.url);

// the phones' key stays the same across restarts (git-ignored), so links opened before the pitch keep working
const KEY_FILE = here("./.phone-key");
const KEY = existsSync(KEY_FILE) ? readFileSync(KEY_FILE, "utf8").trim() : (() => {
  const k = randomBytes(9).toString("base64url");
  writeFileSync(KEY_FILE, k);
  return k;
})();

const clients = new Set();
const stage = new Stage({ onChange: () => broadcast() });

const lanAddresses = () => Object.values(networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal).map((i) => i.address);
const phoneLinks = () => (HOST === "127.0.0.1" ? [] : lanAddresses().map((ip) => ({ ip, a: `http://${ip}:${PORT}/p/a?k=${KEY}`, b: `http://${ip}:${PORT}/p/b?k=${KEY}` })));
const phonesOnline = () => ({ a: [...clients].some((c) => c.role === "a"), b: [...clients].some((c) => c.role === "b") });

function payload(role) {
  return role === "presenter" ? { ...stage.view("presenter"), links: phoneLinks(), phones: phonesOnline(), localLinks: { a: `/p/a?k=${KEY}`, b: `/p/b?k=${KEY}` } } : stage.view(role);
}
function broadcast() {
  for (const c of clients) {
    try { c.res.write(`data: ${JSON.stringify(payload(c.role))}\n\n`); } catch { /* closed; removed on 'close' */ }
  }
}
setInterval(() => { for (const c of clients) { try { c.res.write(": ping\n\n"); } catch {} } }, 15_000).unref();

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
// this computer, by its own name (stops other sites reaching the controls through DNS tricks)
const isLocal = (req) => LOOPBACK.has(req.socket.remoteAddress) && /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host ?? "");
const keyOk = (k) => { const a = Buffer.from(String(k ?? "")), b = Buffer.from(KEY); return a.length === b.length && timingSafeEqual(a, b); };
const sameOrigin = (req) => {
  const o = req.headers.origin;
  if (!o) return true;
  try { return new URL(o).host === req.headers.host; } catch { return false; }
};

const SECURITY = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

createServer(async (req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store", ...SECURITY }); res.end(body); };
  const json = (status, data) => send(status, "application/json; charset=utf-8", JSON.stringify(data));
  const url = new URL(req.url, "http://localhost");
  const path = url.pathname;
  const readBody = async () => {
    let body = "";
    for await (const chunk of req) { body += chunk; if (body.length > 20_000) throw Object.assign(new Error("Too large"), { status: 413 }); }
    try { return JSON.parse(body || "{}"); } catch { throw Object.assign(new Error("Send JSON."), { status: 400 }); }
  };

  try {
    // ---- live state ----
    if (path === "/api/events" && req.method === "GET") {
      const role = url.searchParams.get("role");
      if (role === "presenter" ? !isLocal(req) : !(["a", "b"].includes(role) && keyOk(url.searchParams.get("k")))) return json(403, { error: "Forbidden" });
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive", ...SECURITY });
      const client = { res, role };
      clients.add(client);
      res.write(`retry: 1500\ndata: ${JSON.stringify(payload(role))}\n\n`);
      if (role !== "presenter") broadcast(); // the presenter sees the phone come online
      req.on("close", () => { clients.delete(client); if (role !== "presenter") broadcast(); });
      return;
    }

    // ---- a phone's answers ----
    if (path === "/api/answer" && req.method === "POST") {
      if (!sameOrigin(req)) return json(403, { error: "Forbidden" });
      const { seat, k, answers, final } = await readBody();
      if (!keyOk(k)) return json(403, { error: "This link isn't valid any more. Ask for the new one." });
      try { stage.answer(seat, answers, Boolean(final)); } catch (e) { return json(e.status ?? 400, { error: e.message }); }
      return json(200, { ok: true });
    }

    // ---- presenter controls ----
    const control = path.match(/^\/api\/round\/(new|start|finish|replay|reset)$/);
    if (control && req.method === "POST") {
      if (!isLocal(req) || !sameOrigin(req)) return json(403, { error: "Forbidden" });
      try {
        const act = control[1];
        if (act === "new") stage.newRound();
        else if (act === "start") stage.start();
        else if (act === "finish") stage.finish();
        else if (act === "replay") stage.replay();
        else stage.reset();
      } catch (e) {
        return json(e.status ?? 400, { error: e.message });
      }
      return json(200, { ok: true });
    }
  } catch (e) {
    return json(e.status ?? 500, { error: e.message });
  }

  if (path.startsWith("/api/")) return json(404, { error: "Not found" });
  if (req.method !== "GET") return send(405, "text/plain", "Method not allowed");

  // ---- pages ----
  if (path === "/" || path === "/index.html") {
    if (!isLocal(req)) return send(403, "text/plain; charset=utf-8", "The presenter screen only opens on the laptop running the demo (http://localhost:" + PORT + ").");
    return send(200, "text/html; charset=utf-8", readFileSync(here("./presenter.html")));
  }
  if (path === "/p/a" || path === "/p/b") {
    if (!keyOk(url.searchParams.get("k"))) return send(403, "text/plain; charset=utf-8", "This link isn't valid. Open the link shown on the presenter screen (press S there).");
    return send(200, "text/html; charset=utf-8", readFileSync(here("./phone.html")));
  }
  // the network simulation runs in the browser, from the twin's own code
  const core = path.match(/^\/core\/(world|sim|network|score|rng)\.mjs$/);
  if (core && isLocal(req)) return send(200, "text/javascript; charset=utf-8", readFileSync(here(`../twin/core/${core[1]}.mjs`)));
  send(404, "text/plain", "Not found");
}).listen(PORT, HOST, () => {
  const c = stage.view("presenter");
  console.log(`\nStage demo: open http://localhost:${PORT} on this laptop (F for full screen, S for setup).`);
  if (c.cast.example) console.log(`  Using stage/people.example.json (made-up people). Copy it to stage/people.json and fill in your own.`);
  console.log(`  Pair: ${c.cast.a} and ${c.cast.b} (${c.cast.relation}), ${c.cast.questions} questions, ${stage.cast.seconds}s. The AI posing as ${c.cast.b} has ${c.cast.onlineB} details of their online life.`);
  const ai = Object.entries(c.config).map(([role, r]) => `${role}: ${r.provider}${r.model ? ` ${r.model}` : ""}${r.problem ? ` (! ${r.problem})` : ""}`).join(" | ");
  console.log(`  AI (twin/.env): ${ai}`);
  const links = phoneLinks();
  if (links.length) {
    console.log(`  Phone links (the phones must be on the same network as this laptop):`);
    for (const l of links) console.log(`    ${c.cast.a}: ${l.a}\n    ${c.cast.b}: ${l.b}`);
    console.log(`  If Windows asks, allow Node.js on private networks, or the phones can't connect.`);
  } else {
    console.log(`  Phones are off (HOST=${HOST}). Open the phone pages on this laptop instead: press S on the presenter screen.`);
  }
  console.log(`Press Ctrl+C to stop.\n`);
});
