// Spike server: lists Claude sessions, bridges `claude attach <id>` to xterm.js.
//
// Security model (this endpoint can type into your agents, so it matters):
//  - binds 127.0.0.1 only
//  - every request needs the random per-run token printed at startup
//  - WebSocket upgrades also require a same-origin Origin header, which stops
//    a hostile web page from opening a socket to localhost (CSWSH)
//  - session ids must match ^[0-9a-f]{8}$ before anything is spawned

import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createFeed } from "./cw_feed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4777);
// Bind address. Default is loopback. For LAN/phone use, set COCKPIT_HOST to the
// machine's specific LAN IP (never 0.0.0.0, so docker bridges etc. stay closed).
const HOST = process.env.COCKPIT_HOST ?? "127.0.0.1";
const TOKEN = process.env.COCKPIT_TOKEN ?? randomBytes(16).toString("hex");
const ID_RE = /^[0-9a-f]{8}$/;
// Host allowlist (blocks DNS rebinding) and the matching same-origin set.
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));

const STATIC = {
  "/": ["public/index.html", "text/html; charset=utf-8"],
  "/app.js": ["public/app.js", "text/javascript; charset=utf-8"],
  "/vendor/xterm.js": ["node_modules/@xterm/xterm/lib/xterm.js", "text/javascript; charset=utf-8"],
  "/vendor/xterm.css": ["node_modules/@xterm/xterm/css/xterm.css", "text/css; charset=utf-8"],
  "/vendor/addon-fit.js": [
    "node_modules/@xterm/addon-fit/lib/addon-fit.js",
    "text/javascript; charset=utf-8",
  ],
  "/vendor/addon-webgl.js": [
    "node_modules/@xterm/addon-webgl/lib/addon-webgl.js",
    "text/javascript; charset=utf-8",
  ],
};

function tokenOk(candidate) {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

// One `claude agents --json` at a time, result shared for 2s: the cockpit
// polls, and each call spawns a process we do not want to stack up.
let agentsCache = { at: 0, value: null, inflight: null };
function listAgents() {
  const now = Date.now();
  if (agentsCache.value && now - agentsCache.at < 2000) return Promise.resolve(agentsCache.value);
  if (agentsCache.inflight) return agentsCache.inflight;
  agentsCache.inflight = new Promise((resolve, reject) => {
    execFile("claude", ["agents", "--json"], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      agentsCache.inflight = null;
      if (err) return reject(err);
      try {
        const parsed = JSON.parse(stdout);
        agentsCache = { at: Date.now(), value: parsed, inflight: null };
        resolve(parsed);
      } catch (e) {
        reject(e);
      }
    });
  });
  return agentsCache.inflight;
}

// cw enrichment. Each cw call is a ~0.5s Python process, so the feed is
// demand-driven and shared by every viewer: one process per source per
// interval, and none at all while nobody is looking.
function runCw(args) {
  return new Promise((resolve, reject) => {
    execFile("cw", args, { timeout: 25000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(err);
      try {
        resolve(JSON.parse(stdout));
      } catch (e) {
        reject(e);
      }
    });
  });
}
const cwFeed = createFeed({
  run: runCw,
  intervalMs: Math.max(5, Number(process.env.COCKPIT_CW_INTERVAL_S ?? 20)) * 1000,
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  if (!ALLOWED_HOSTS.has(req.headers.host ?? "") || !tokenOk(url.searchParams.get("t"))) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (url.pathname === "/api/agents") {
    try {
      const agents = await listAgents();
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(agents));
    } catch (e) {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: String(e.message ?? e) }));
    }
    return;
  }
  if (url.pathname === "/api/cw") {
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(await cwFeed.get()));
    return;
  }
  const entry = STATIC[url.pathname];
  if (!entry) {
    res.writeHead(404).end("not found");
    return;
  }
  try {
    let body = await readFile(join(HERE, entry[0]));
    // The page's own <script>/<link> URLs need the token too; inject it here.
    if (url.pathname === "/") body = body.toString().replaceAll("__T__", TOKEN);
    res.writeHead(200, { "content-type": entry[1], "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(500).end("read error");
  }
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const id = url.searchParams.get("id") ?? "";
  if (
    url.pathname !== "/pty" ||
    !ALLOWED_HOSTS.has(req.headers.host ?? "") ||
    !tokenOk(url.searchParams.get("t")) ||
    !ALLOWED_ORIGINS.has(req.headers.origin ?? "") ||
    !ID_RE.test(id)
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => attach(ws, id, url));
});

function attach(ws, id, url) {
  const rows = Math.max(5, Math.min(Number(url.searchParams.get("rows")) || 30, 200));
  const cols = Math.max(20, Math.min(Number(url.searchParams.get("cols")) || 100, 400));
  const child = spawn("python3", ["-I", join(HERE, "pty_bridge.py"), id, String(rows), String(cols)], {
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  const control = child.stdio[3];
  let stderr = "";
  child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-500)));
  child.stdout.on("data", (d) => ws.readyState === ws.OPEN && ws.send(d, { binary: true }));
  child.on("exit", (code) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "exit", code, stderr: stderr.trim() }));
      ws.close();
    }
  });
  ws.on("message", (raw, isBinary) => {
    if (isBinary) {
      child.stdin.write(raw);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "input" && typeof msg.data === "string") child.stdin.write(msg.data);
    if (msg.type === "resize" && Number.isInteger(msg.rows) && Number.isInteger(msg.cols)) {
      control.write(`R ${msg.rows} ${msg.cols}\n`);
    }
  });
  // Closing the socket detaches; the Claude daemon keeps the session running.
  const stop = () => child.kill("SIGTERM");
  ws.on("close", stop);
  ws.on("error", stop);
}

server.listen(PORT, HOST, () => {
  console.log(`cw-cockpit listening: http://${HOST}:${PORT}/?t=${TOKEN}`);
});
