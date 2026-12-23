// One HTTP + WebSocket listener under one policy (http-guards.mjs). Every request and upgrade needs a
// Host this listener serves and its token; upgrades also need its Origin. The policy is bound to the
// request before any handler runs, so the shared APIs answer by the listener the request came in on.

import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import { verifyUpgradeIdentity } from "./claude-agents.mjs";
import { errMessage } from "./errors.mjs";
import { bindPolicy, tokenMatches } from "./http-guards.mjs";
import { SESSION_RE } from "./launcher.mjs";
import { isClaudeSurfaceRef, PTY_IDENTITY_QUERY_KEY } from "./public/lib/claude-agent.js";
import { KIND_CLAUDE, KIND_TMUX } from "./public/lib/kinds.js";
import { MODULE_ROUTE, serveModule } from "./static-modules.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./http-guards.mjs").ListenerPolicy} ListenerPolicy */

// Request targets are paths; the base only completes them, so it need not be the real address.
const URL_BASE = "http://cockpit";

/**
 * @param {object} deps
 * @param {ListenerPolicy} deps.policy
 * @param {string} deps.publicDir
 * @param {ReturnType<typeof import("./static-modules.mjs").staticFiles>} deps.staticRoutes
 * @param {(req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>} deps.handleApi
 *   answers an API request and returns true, or returns false for a path that is none of its own
 * @param {(options?: { fresh?: boolean, afterStart?: boolean }) => Promise<unknown>} deps.listAgents
 * @param {import("./pty-attach.mjs").Attach} deps.attach
 */
export function createListener({ policy, publicDir, staticRoutes, handleApi, listAgents, attach }) {
  /** @param {unknown} candidate */
  const tokenOk = (candidate) => tokenMatches(candidate, policy.token);
  /** @param {IncomingMessage} req */
  const hostOk = (req) => policy.allowedHosts.has(req.headers.host ?? "");

  const server = createServer(async (req, res) => {
    bindPolicy(req, policy);
    const url = URL.parse(req.url ?? "/", URL_BASE);
    if (!url) {
      res.writeHead(400).end("bad request");
      return;
    }
    // Matched on the raw request path: URL parsing would already have collapsed "/../".
    const moduleMatch = MODULE_ROUTE.exec((req.url ?? "").split(/[?#]/, 1)[0] ?? "");
    if (moduleMatch && req.method === "GET" && hostOk(req)) {
      await serveModule(res, moduleMatch[1] ?? "", moduleMatch[2] ?? "", publicDir, tokenOk);
      return;
    }
    if (!hostOk(req) || !tokenOk(url.searchParams.get("t"))) {
      res.writeHead(403).end("forbidden");
      return;
    }
    if (await handleApi(req, res, url)) return;
    const entry = staticRoutes[url.pathname];
    if (!entry) {
      res.writeHead(404).end("not found");
      return;
    }
    try {
      /** @type {Buffer | string} */
      let body = await readFile(entry[0]);
      // The page's own <script>/<link> URLs need the token too; inject it here.
      if (url.pathname === "/") body = body.toString().replaceAll("__T__", policy.token);
      res.writeHead(200, { "content-type": entry[1], "cache-control": "no-store" });
      res.end(body);
    } catch {
      res.writeHead(500).end("read error");
    }
  });

  /** @param {string} kind @param {string} id */
  const targetOk = (kind, id) =>
    kind === KIND_CLAUDE
      ? policy.claudeAttach && isClaudeSurfaceRef(id)
      : kind === KIND_TMUX && policy.shellAccess && SESSION_RE.test(id);

  // Every connection, upgraded or not: close() ends them, where server.close() only stops new ones.
  /** @type {Set<import("node:net").Socket>} */
  const sockets = new Set();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });

  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", async (req, socket, head) => {
    // The HTTP server's own error handling ends at the upgrade: a reset here would otherwise be uncaught.
    socket.on("error", () => socket.destroy());
    bindPolicy(req, policy);
    const url = URL.parse(req.url ?? "/", URL_BASE);
    if (!url) return socket.destroy();
    const id = url.searchParams.get("id") ?? "";
    const kind = url.searchParams.get("kind") ?? "";
    if (
      url.pathname !== "/pty" ||
      !hostOk(req) ||
      !tokenOk(url.searchParams.get("t")) ||
      !policy.allowedOrigins.has(req.headers.origin ?? "") ||
      !targetOk(kind, id)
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

  return {
    /** @param {number} port @param {string} host @returns {Promise<void>} */
    listen: (port, host) =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          server.off("error", reject);
          server.on("error", (err) => console.error(`cw-cockpit: listener on ${host}:${port}: ${errMessage(err)}`));
          resolve();
        });
      }),
    /**
     * Stops listening, then drops every connection: requests, WebSockets and upgrades still being verified.
     * @returns {Promise<void>}
     */
    close() {
      const done = new Promise((resolve) => server.close(() => resolve(undefined)));
      for (const socket of sockets) socket.destroy();
      return done.then(() => undefined);
    },
  };
}
