// Serves Claude sessions, the cw queue and xterm.js attachments, and launches agents/terminals in workspaces.
// Security model (this server can type into your agents and open shells):
//  - binds 127.0.0.1 by default
//  - every request needs the random per-run token printed at startup
//  - the Host header must be one we serve (blocks DNS rebinding)
//  - WebSocket upgrades and POSTs require a same-origin Origin header (blocks CSWSH/CSRF)
//  - session ids / names are validated before anything is spawned
//  - launching and attaching terminals requires loopback or COCKPIT_ALLOW_LAN_LAUNCH=1
import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import { createBoardArtApi } from "./board-art-api.mjs";
import { createSystemAgentsReader, verifyUpgradeIdentity, withValidatedCwSessionIds } from "./claude-agents.mjs";
import { CONFIG_SCHEMA, readEditorState, saveConfigText, validateConfigText } from "./config-editor.mjs";
import { createFeed } from "./cw_feed.mjs";
import { cwFeedConfig } from "./cw-feed-config.mjs";
import { runCw } from "./cw-run.mjs";
import { errCode, errMessage, errStderr, isJsonObject } from "./errors.mjs";
import { createFilesApi } from "./files-api.mjs";
import { createTmux, DEFAULT_TMUX_SOCKET, listDir, loadConfig, RequestError, SESSION_RE } from "./launcher.mjs";
import { createPtyInput } from "./pty-input.mjs";
import { isClaudeSurfaceRef, PTY_IDENTITY_QUERY_KEY } from "./public/lib/claude-agent.js";
import { KIND_CLAUDE, KIND_TMUX } from "./public/lib/kinds.js";
import { recordsFor } from "./records-config.mjs";
import { defaultServerConfigText, SERVER_CONFIG_SCHEMA, validateServerConfigText } from "./server-config.mjs";
import { createServersApi } from "./servers-api.mjs";
import { MODULE_ROUTE, serveModule, staticFiles } from "./static-modules.mjs";
import { createTerminalsApi } from "./terminals-api.mjs";

// The DOM-free browser input module is checked by the baseline JS gate.
/** @type {{key: string, omit: string}} */
const CW_BOARD_QUERY = createRequire(import.meta.url)("./public/lib/board/input.js").CW_BOARD_QUERY;
/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("ws").WebSocket} PtySocket */
const HERE = dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 4777);
// Bind address. Default is loopback. For LAN/phone use, set COCKPIT_HOST to the
// machine's specific LAN IP (never 0.0.0.0, so docker bridges etc. stay closed).
const HOST = process.env.COCKPIT_HOST ?? "127.0.0.1";
const TOKEN = process.env.COCKPIT_TOKEN ?? randomBytes(16).toString("hex");
// Host allowlist (blocks DNS rebinding) and the matching same-origin set.
const ALLOWED_HOSTS = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([...ALLOWED_HOSTS].map((h) => `http://${h}`));
const CONFIG_PATH = process.env.COCKPIT_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "config.json");
const SERVER_CONFIG_PATH =
  process.env.COCKPIT_SERVER_CONFIG ?? join(homedir(), ".config", "cw-cockpit", "servers.json");
const TMUX_SOCKET = process.env.COCKPIT_TMUX_SOCKET ?? DEFAULT_TMUX_SOCKET;
const IS_LOOPBACK = HOST === "localhost" || HOST === "::1" || HOST.startsWith("127.");
// A plain-terminal launch is a shell. Over the LAN that is one leaked token
// away from a stranger's shell, so it is opt-in there.
const SHELL_ACCESS = IS_LOOPBACK || process.env.COCKPIT_ALLOW_LAN_LAUNCH === "1";
// A 64KB config as JSON-escaped text; the default 4KB body cap would reject real configs.
const CONFIG_BODY_MAX = 256 * 1024;
const tmux = createTmux({ socket: TMUX_SOCKET, conf: join(HERE, "tmux.conf") });
/** Absolute paths, resolved once at startup: a missing dependency fails loudly here, not as a 404 later. */
const STATIC = staticFiles(HERE);
/** @param {unknown} candidate */
function tokenOk(candidate) {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(TOKEN);
  return a.length === b.length && timingSafeEqual(a, b);
}
const { list: listAgents } = createSystemAgentsReader();
// All viewers share the demand-driven feed.
const cwFeed = createFeed({
  run: withValidatedCwSessionIds(runCw),
  intervalMs: Math.max(5, Number(process.env.COCKPIT_CW_INTERVAL_S ?? 20)) * 1000,
  ...cwFeedConfig(),
});
let cwReadOrdinal = 0;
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

const httpDeps = { readJson, requireSameOriginJsonPost, requireShellAccess, sendJson };
const serversApi = createServersApi({
  configPath: SERVER_CONFIG_PATH,
  tmux,
  shellAccess: SHELL_ACCESS,
  ...httpDeps,
});
const terminalsApi = createTerminalsApi({
  configPath: CONFIG_PATH,
  tmux,
  ...recordsFor(process.env, TMUX_SOCKET),
  shellAccess: SHELL_ACCESS,
  ...httpDeps,
});
terminalsApi.startRecording();
const filesApi = createFilesApi({ ...httpDeps, configPath: CONFIG_PATH, isAllowed: () => SHELL_ACCESS });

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
      await serversApi.list(req, res);
    } else if (path === "/api/servers/launch") {
      await serversApi.launch(req, res);
    } else if (path === "/api/servers/relaunch") {
      await serversApi.relaunch(req, res);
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
      await terminalsApi.launchers(req, res);
    } else if (path === "/api/tree") {
      const cfg = await loadConfig(CONFIG_PATH);
      sendJson(res, 200, await listDir(cfg.root, url.searchParams.get("path") ?? ""));
    } else if (path === "/api/terminals") {
      await terminalsApi.list(req, res);
    } else if (path.startsWith("/api/terminals/")) {
      await terminalsApi.action(path)(req, res);
    } else if (path === "/api/launch") {
      await terminalsApi.launch(req, res);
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
    } else {
      sendJson(res, 404, { error: "not found" });
    }
  } catch (err) {
    const [status, body] = errorBody(err);
    sendJson(res, status, body);
  }
  return true;
}

const boardArtApi = createBoardArtApi(process.env.COCKPIT_ART_URL, cwFeed, httpDeps);
const server = createServer(async (req, res) => {
  const url = URL.parse(req.url ?? "/", `http://${HOST}:${PORT}`);
  if (!url) {
    res.writeHead(400).end("bad request");
    return;
  }
  // Matched on the raw request path: URL parsing would already have collapsed "/../".
  const moduleMatch = MODULE_ROUTE.exec((req.url ?? "").split(/[?#]/, 1)[0] ?? "");
  if (moduleMatch && req.method === "GET" && ALLOWED_HOSTS.has(req.headers.host ?? "")) {
    await serveModule(res, moduleMatch[1] ?? "", moduleMatch[2] ?? "", join(HERE, "public"), tokenOk);
    return;
  }
  if (!ALLOWED_HOSTS.has(req.headers.host ?? "") || !tokenOk(url.searchParams.get("t"))) {
    res.writeHead(403).end("forbidden");
    return;
  }
  if (await boardArtApi(req, res, url)) return;
  if (url.pathname === "/api/agents") {
    try {
      return sendJson(res, 200, await listAgents({ fresh: url.searchParams.get("fresh") === "1" }));
    } catch (e) {
      return sendJson(res, 502, { error: errMessage(e) });
    }
  }
  if (await handleLauncherApi(req, res, url)) return;
  if (await filesApi(req, res, url)) return;
  if (url.pathname === "/api/cw") {
    const wait = url.searchParams.get("wait") === "1";
    const read = url.searchParams.get(CW_BOARD_QUERY.key) === CW_BOARD_QUERY.omit ? cwFeed.getRail : cwFeed.get;
    cwReadOrdinal++;
    try {
      let ordinal, snapshot;
      // Another viewer can start new source refreshes while this read is waiting.
      do {
        ordinal = cwReadOrdinal;
        snapshot = await read({ wait });
      } while (wait && ordinal !== cwReadOrdinal);
      return sendJson(res, 200, snapshot);
    } catch (e) {
      return sendJson(res, 502, { error: errMessage(e) });
    }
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
server.on("upgrade", async (req, socket, head) => {
  const url = new URL(req.url ?? "/", `http://${HOST}:${PORT}`);
  const id = url.searchParams.get("id") ?? "";
  const kind = url.searchParams.get("kind") ?? "";
  const targetOk =
    kind === KIND_CLAUDE ? isClaudeSurfaceRef(id) : kind === KIND_TMUX && SHELL_ACCESS && SESSION_RE.test(id);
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
  const expectedSessionId = url.searchParams.get(PTY_IDENTITY_QUERY_KEY);
  if (kind !== KIND_CLAUDE && expectedSessionId !== null) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  const identityStatus = await verifyUpgradeIdentity(
    /** @type {Pick<import("node:events").EventEmitter, "once" | "removeListener"> & { destroyed?: boolean }} */ (
      socket
    ),
    id,
    expectedSessionId,
    listAgents,
  );
  if (identityStatus !== 0) {
    if (identityStatus > 0 && !socket.destroyed) socket.write(`HTTP/1.1 ${identityStatus} Rejected\r\n\r\n`);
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
  const attachEnded = kind === KIND_TMUX ? terminalsApi.watchAttach(child.stdout, id) : null;
  child.stdout.on("data", (d) => ws.readyState === ws.OPEN && ws.send(d, { binary: true }));
  child.on("exit", async (code) => {
    const serverGone = attachEnded && ws.readyState === ws.OPEN ? await attachEnded() : false;
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "exit", code, stderr: stderr.trim(), serverGone }));
      ws.close();
    }
  });
  // Input from the page: tmux panes leave copy-mode before a typed key (pty-input.mjs).
  const input = createPtyInput({
    scroll: kind === KIND_TMUX ? { socket: TMUX_SOCKET, session: id } : null,
    write: (data) => {
      if (child.stdin.writable) child.stdin.write(data);
    },
    resize: (rows, cols) => writeControl(`R ${rows} ${cols}\n`),
  });
  ws.on("message", input.onMessage);
  // Closing the socket detaches; the daemon keeps the session running.
  const stop = () => {
    input.dispose();
    child.kill("SIGTERM");
  };
  ws.on("close", stop);
  ws.on("error", stop);
}

server.listen(PORT, HOST, () => {
  console.log(`cw-cockpit listening: http://${HOST}:${PORT}/?t=${TOKEN}`);
  if (!SHELL_ACCESS) console.log("terminals disabled (non-loopback bind); COCKPIT_ALLOW_LAN_LAUNCH=1 enables them");
});
