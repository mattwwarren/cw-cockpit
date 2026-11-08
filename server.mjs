// cw-cockpit server: lists Claude sessions and the cw queue, bridges
// `claude attach <id>` and cockpit-hosted tmux terminals to xterm.js, and
// launches configured agents/terminals in workspace directories.
//
// Security model (this server can type into your agents and open shells):
//  - binds 127.0.0.1 by default
//  - every request needs the random per-run token printed at startup
//  - the Host header must be one we serve (blocks DNS rebinding)
//  - WebSocket upgrades and POSTs also require a same-origin Origin header,
//    which stops a hostile web page from reaching localhost (CSWSH/CSRF)
//  - session ids / names are validated before anything is spawned
//  - launching and attaching terminals (shell access) is refused when bound to
//    a non-loopback address unless COCKPIT_ALLOW_LAN_LAUNCH=1

import { execFile, spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { CONFIG_SCHEMA, readEditorState, saveConfigText, validateConfigText } from "./config-editor.mjs";
import { createFeed } from "./cw_feed.mjs";
import { errCode, errMessage, errStderr, isJsonObject } from "./errors.mjs";
import {
  commandAvailable,
  createTmux,
  listDir,
  loadConfig,
  RequestError,
  resolveInRoot,
  SESSION_RE,
} from "./launcher.mjs";
import {
  defaultServerConfigText,
  loadServerConfig,
  SERVER_CONFIG_SCHEMA,
  validateServerConfigText,
} from "./server-config.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("ws").WebSocket} PtySocket */

/**
 * The fields attach() reads from a client's JSON text frame. The frame is
 * untrusted: every field may be absent or of any type.
 * @typedef {object} ClientMessage
 * @property {unknown} [type]
 * @property {unknown} [data]
 * @property {unknown} [rows]
 * @property {unknown} [cols]
 */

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

const CONFIG_PATH = process.env.COCKPIT_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "config.json");
const SERVER_CONFIG_PATH =
  process.env.COCKPIT_SERVER_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "servers.json");
const TMUX_SOCKET = process.env.COCKPIT_TMUX_SOCKET ?? "cw-cockpit";
const IS_LOOPBACK = HOST === "localhost" || HOST === "::1" || HOST.startsWith("127.");
// A plain-terminal launch is a shell. Over the LAN that is one leaked token
// away from a stranger's shell, so it is opt-in there.
const SHELL_ACCESS = IS_LOOPBACK || process.env.COCKPIT_ALLOW_LAN_LAUNCH === "1";
// A 64KB config as JSON-escaped text; the default 4KB body cap would reject real configs.
const CONFIG_BODY_MAX = 256 * 1024;
const tmux = createTmux({ socket: TMUX_SOCKET, conf: join(HERE, "tmux.conf") });

const require = createRequire(import.meta.url);
/**
 * A file inside an installed dependency, found through Node's own resolution so it works
 * wherever the package manager put it: pnpm nests dependencies under this directory, but
 * an npm/npx/global install hoists them NEXT TO this package, where a fixed
 * `node_modules/...` path would 404.
 * @param {string} pkg
 * @param {string} rel
 */
const vendorFile = (pkg, rel) => join(dirname(require.resolve(`${pkg}/package.json`)), rel);
/** @param {string} rel */
const appFile = (rel) => join(HERE, rel);

const JS = "text/javascript; charset=utf-8";
/** Absolute paths, resolved once at startup: a missing dependency fails loudly here, not as a 404 later. */
/** @type {Record<string, [path: string, contentType: string] | undefined>} */
const STATIC = {
  "/": [appFile("public/index.html"), "text/html; charset=utf-8"],
  "/app.js": [appFile("public/app.js"), JS],
  "/config-dialog.js": [appFile("public/config-dialog.js"), JS],
  "/vendor/xterm.js": [vendorFile("@xterm/xterm", "lib/xterm.js"), JS],
  "/vendor/xterm.css": [vendorFile("@xterm/xterm", "css/xterm.css"), "text/css; charset=utf-8"],
  "/vendor/addon-fit.js": [vendorFile("@xterm/addon-fit", "lib/addon-fit.js"), JS],
  "/vendor/addon-webgl.js": [vendorFile("@xterm/addon-webgl", "lib/addon-webgl.js"), JS],
};

/** @param {unknown} candidate */
function tokenOk(candidate) {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}

const MODULE_ROUTE = /^\/m\/([^/]+)\/(.+)$/;
const MODULE_TYPES = new Map([
  [".js", JS],
  [".css", "text/css; charset=utf-8"],
]);

/**
 * Serves `/m/<token>/<path under public/>`: the front-end's ES modules and stylesheets. The token
 * is in the path, not the query, so a module's relative imports inherit it. Only `.js` and `.css`
 * that really live inside `public/` are served (realpath-contained, so a symlink cannot escape).
 * Everything under public/ is readable by anyone holding the token: never put secrets there.
 * @param {ServerResponse} res
 * @param {string} token candidate token from the URL
 * @param {string} rawRel the still-percent-encoded path under public/
 */
async function serveModule(res, token, rawRel) {
  if (!tokenOk(token)) {
    res.writeHead(403).end("forbidden");
    return;
  }
  const notFound = () => res.writeHead(404).end("not found");
  let rel;
  try {
    rel = decodeURIComponent(rawRel);
  } catch {
    return notFound();
  }
  const type = MODULE_TYPES.get(extname(rel));
  if (rel.includes("\0") || !type) return notFound();
  try {
    const publicDir = await realpath(appFile("public"));
    const file = await realpath(join(publicDir, rel));
    if (!file.startsWith(publicDir + sep)) return notFound();
    const body = await readFile(file);
    res.writeHead(200, {
      "content-type": type,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    });
    res.end(body);
  } catch {
    notFound();
  }
}

// One `claude agents --json` at a time, result shared for 2s: the cockpit
// polls, and each call spawns a process we do not want to stack up.
/** @type {{ at: number, value: unknown, inflight: Promise<unknown> | null }} */
let agentsCache = { at: 0, value: null, inflight: null };
/** @returns {Promise<unknown>} */
function listAgents() {
  const now = Date.now();
  if (agentsCache.value && now - agentsCache.at < 2000) return Promise.resolve(agentsCache.value);
  if (agentsCache.inflight) return agentsCache.inflight;
  agentsCache.inflight = new Promise((resolve, reject) => {
    execFile("claude", ["agents", "--json"], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      agentsCache.inflight = null;
      if (err) return reject(err);
      try {
        /** @type {unknown} */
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
/**
 * @param {string[]} args
 * @returns {Promise<unknown>}
 */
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

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * @param {IncomingMessage} req
 * @param {number} [max]
 * @returns {Promise<Record<string, unknown>>}
 */
async function readJson(req, max = 4096) {
  let size = 0;
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) throw new RequestError("body too large", 413);
    chunks.push(chunk);
  }
  try {
    /** @type {unknown} */
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (!isJsonObject(parsed)) throw new Error("not an object");
    return parsed;
  } catch {
    throw new RequestError("body must be a JSON object");
  }
}

// State-changing requests: JSON content type (forces a CORS preflight for
// cross-origin callers) and a same-origin Origin header.
/** @param {IncomingMessage} req */
function requireSameOriginJsonPost(req) {
  if (req.method !== "POST") throw new RequestError("POST required", 405);
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    throw new RequestError("content-type must be application/json", 415);
  if (!ALLOWED_ORIGINS.has(req.headers.origin ?? "")) throw new RequestError("bad origin", 403);
}

function requireShellAccess() {
  if (!SHELL_ACCESS) {
    throw new RequestError(
      "terminals are disabled while bound to a non-loopback address; set COCKPIT_ALLOW_LAN_LAUNCH=1 to allow",
      403,
    );
  }
}

/**
 * @param {unknown} err
 * @returns {[number, { error: string }]}
 */
function errorBody(err) {
  if (err instanceof RequestError) return [err.status, { error: err.message }];
  if (errCode(err) === "ENOENT") return [502, { error: "tmux is not installed (needed to host terminals)" }];
  return [
    502,
    {
      error: String(errStderr(err) || errMessage(err))
        .trim()
        .slice(0, 300),
    },
  ];
}

// Launcher API. Returns true when it handled the request.
/**
 * @param {IncomingMessage} req
 * @param {ServerResponse} res
 * @param {URL} url
 * @returns {Promise<boolean>}
 */
async function handleLauncherApi(req, res, url) {
  const path = url.pathname;
  if (
    !path.startsWith("/api/launch") &&
    !path.startsWith("/api/tree") &&
    !path.startsWith("/api/terminals") &&
    !path.startsWith("/api/config") &&
    !path.startsWith("/api/servers") &&
    !path.startsWith("/api/server-config")
  ) {
    return false;
  }
  try {
    if (path === "/api/servers") {
      const cfg = await loadServerConfig(SERVER_CONFIG_PATH);
      const servers = await Promise.all(
        cfg.servers.map(async (s) => ({
          id: s.id,
          label: s.label,
          path: s.path,
          available: await commandAvailable(s.command),
        })),
      );
      sendJson(res, 200, { root: cfg.root, servers, warnings: cfg.warnings, shellAccess: SHELL_ACCESS });
    } else if (path === "/api/servers/launch") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      const body = await readJson(req);
      const cfg = await loadServerConfig(SERVER_CONFIG_PATH);
      const preset = cfg.servers.find((s) => s.id === body.server);
      if (!preset) throw new RequestError(`unknown server command ${JSON.stringify(body.server)}`);
      const { abs } = await resolveInRoot(cfg.root, preset.path);
      if (!(await commandAvailable(preset.command)))
        throw new RequestError(`${preset.command?.[0]} was not found on PATH`);
      sendJson(res, 200, await tmux.launch({ cwd: abs, launcher: preset, purpose: "server" }));
    } else if (path === "/api/server-config" && req.method !== "POST") {
      requireShellAccess();
      sendJson(
        res,
        200,
        await readEditorState(SERVER_CONFIG_PATH, {
          defaultText: defaultServerConfigText(),
          schema: SERVER_CONFIG_SCHEMA,
        }),
      );
    } else if (path === "/api/server-config/validate") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      sendJson(res, 200, await validateServerConfigText((await readJson(req, CONFIG_BODY_MAX)).text));
    } else if (path === "/api/server-config") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      const { saved, validation } = await saveConfigText(
        SERVER_CONFIG_PATH,
        (await readJson(req, CONFIG_BODY_MAX)).text,
        { validate: validateServerConfigText },
      );
      sendJson(res, saved ? 200 : 400, { saved, ...validation });
    } else if (path === "/api/launchers") {
      const cfg = await loadConfig(CONFIG_PATH);
      const launchers = await Promise.all(
        cfg.launchers.map(async (l) => ({
          id: l.id,
          label: l.label,
          available: await commandAvailable(l.command),
          // A plain login shell (`command: null`): what a one-click split should open.
          shell: l.command === null,
        })),
      );
      sendJson(res, 200, {
        root: cfg.root,
        // tmux records each session's directory as a realpath, so a UI that turns a session's
        // directory back into a root-relative path needs to match this form as well.
        rootReal: await realpath(cfg.root).catch(() => cfg.root),
        default: cfg.default,
        launchers,
        warnings: cfg.warnings,
        shellAccess: SHELL_ACCESS,
        source: cfg.source,
      });
    } else if (path === "/api/tree") {
      const cfg = await loadConfig(CONFIG_PATH);
      sendJson(res, 200, await listDir(cfg.root, url.searchParams.get("path") ?? ""));
    } else if (path === "/api/terminals") {
      sendJson(res, 200, { terminals: SHELL_ACCESS ? await tmux.list() : [] });
    } else if (path === "/api/launch") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      const body = await readJson(req);
      const cfg = await loadConfig(CONFIG_PATH);
      const launcher = cfg.launchers.find((l) => l.id === body.launcher);
      if (!launcher) throw new RequestError(`unknown launcher ${JSON.stringify(body.launcher)}`);
      if (!(await commandAvailable(launcher.command)))
        throw new RequestError(`${launcher.command?.[0] ?? launcher.label} was not found on PATH`);
      const { abs } = await resolveInRoot(cfg.root, body.path ?? "");
      sendJson(res, 200, await tmux.launch({ cwd: abs, launcher }));
    } else if (path === "/api/config" && req.method !== "POST") {
      // The config defines what the launcher runs (and may hold env secrets): same gate as launching.
      requireShellAccess();
      sendJson(res, 200, await readEditorState(CONFIG_PATH, { schema: CONFIG_SCHEMA }));
    } else if (path === "/api/config/validate") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      sendJson(res, 200, await validateConfigText((await readJson(req, CONFIG_BODY_MAX)).text));
    } else if (path === "/api/config") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      const { saved, validation } = await saveConfigText(CONFIG_PATH, (await readJson(req, CONFIG_BODY_MAX)).text);
      if (saved) sendJson(res, 200, { saved: true, ...validation });
      else sendJson(res, 400, { error: "config has problems; nothing was saved", saved: false, ...validation });
    } else if (path === "/api/terminals/kill") {
      requireSameOriginJsonPost(req);
      requireShellAccess();
      const body = await readJson(req);
      await tmux.kill(typeof body.name === "string" ? body.name : "");
      sendJson(res, 200, { ok: true });
    } else {
      sendJson(res, 404, { error: "not found" });
    }
  } catch (err) {
    const [status, body] = errorBody(err);
    sendJson(res, status, body);
  }
  return true;
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  // Matched on the raw request path: URL parsing would already have collapsed "/../".
  const moduleMatch = MODULE_ROUTE.exec((req.url ?? "").split(/[?#]/, 1)[0] ?? "");
  if (moduleMatch && req.method === "GET" && ALLOWED_HOSTS.has(req.headers.host ?? "")) {
    await serveModule(res, moduleMatch[1] ?? "", moduleMatch[2] ?? "");
    return;
  }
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
      res.end(JSON.stringify({ error: errMessage(e) }));
    }
    return;
  }
  if (await handleLauncherApi(req, res, url)) return;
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
    /** @type {Buffer | string} */
    let body = await readFile(entry[0]);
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
  const kind = url.searchParams.get("kind") ?? "";
  // claude: an 8-hex daemon session id. tmux: a cockpit-hosted terminal, which
  // is shell access and so follows the SHELL_ACCESS rule.
  const targetOk = kind === "claude" ? ID_RE.test(id) : kind === "tmux" ? SHELL_ACCESS && SESSION_RE.test(id) : false;
  if (
    url.pathname !== "/pty" ||
    !ALLOWED_HOSTS.has(req.headers.host ?? "") ||
    !tokenOk(url.searchParams.get("t")) ||
    !ALLOWED_ORIGINS.has(req.headers.origin ?? "") ||
    !targetOk
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  wss.handleUpgrade(req, socket, head, (ws) => attach(ws, kind, id, url));
});

/**
 * @param {PtySocket} ws
 * @param {string} kind
 * @param {string} id
 * @param {URL} url
 */
function attach(ws, kind, id, url) {
  const rows = Math.max(5, Math.min(Number(url.searchParams.get("rows")) || 30, 200));
  const cols = Math.max(20, Math.min(Number(url.searchParams.get("cols")) || 100, 400));
  const child = spawn("python3", ["-I", join(HERE, "pty_bridge.py"), kind, id, String(rows), String(cols)], {
    stdio: ["pipe", "pipe", "pipe", "pipe"],
    env: { ...process.env, COCKPIT_TMUX_SOCKET: TMUX_SOCKET },
  });
  const control = child.stdio[3];
  /** @param {string} line */
  const writeControl = (line) => {
    if (control && "write" in control) control.write(line);
  };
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
    /** @type {ClientMessage} */
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (msg.type === "input" && typeof msg.data === "string") child.stdin.write(msg.data);
    if (msg.type === "resize" && Number.isInteger(msg.rows) && Number.isInteger(msg.cols)) {
      writeControl(`R ${msg.rows} ${msg.cols}\n`);
    }
  });
  // Closing the socket detaches; the Claude daemon (or tmux) keeps the session running.
  const stop = () => child.kill("SIGTERM");
  ws.on("close", stop);
  ws.on("error", stop);
}

server.listen(PORT, HOST, () => {
  console.log(`cw-cockpit listening: http://${HOST}:${PORT}/?t=${TOKEN}`);
  if (!SHELL_ACCESS) console.log("terminals disabled (non-loopback bind); COCKPIT_ALLOW_LAN_LAUNCH=1 enables them");
});
