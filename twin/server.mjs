// Twin check: Alin's side project, separate from Memory Pairs (it copies its look, not its code).
//   node twin/server.mjs        then open http://localhost:8790
// Only reachable from this computer (listens on 127.0.0.1). Re-reads the files on every request,
// so editing page.html or core/*.mjs only needs a reload.
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";

const PORT = Number(process.env.PORT || 8790);
const here = (f) => new URL(f, import.meta.url);

createServer((req, res) => {
  const send = (status, type, body) => { res.writeHead(status, { "content-type": type, "cache-control": "no-store" }); res.end(body); };
  const url = new URL(req.url, "http://localhost");
  if (req.method !== "GET") return send(405, "text/plain", "Method not allowed");
  if (url.pathname === "/" || url.pathname === "/index.html") return send(200, "text/html; charset=utf-8", readFileSync(here("./page.html")));
  const m = url.pathname.match(/^\/core\/([a-z]+\.mjs)$/);
  if (m && existsSync(here(`./core/${m[1]}`))) return send(200, "text/javascript; charset=utf-8", readFileSync(here(`./core/${m[1]}`)));
  send(404, "text/plain", "Not found");
}).listen(PORT, "127.0.0.1", () => {
  console.log(`Twin check running locally: http://localhost:${PORT}\nPress Ctrl+C to stop.`);
});
