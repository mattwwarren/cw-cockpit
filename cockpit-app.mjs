// The cockpit's APIs, one instance of each, and the listeners that serve them. Several listeners can
// share one app: each brings its own policy (http-guards.mjs), which the APIs read from the request.

import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { createBoardArtApi } from "./board-art-api.mjs";
import { readEditorState, saveConfigText, validateConfigText } from "./config-editor.mjs";
import { errMessage } from "./errors.mjs";
import { createFilesApi } from "./files-api.mjs";
import {
  CONFIG_BODY_MAX,
  errorBody,
  policyOf,
  readJson,
  requireSameOriginJsonPost,
  requireShellAccess,
  sendJson,
} from "./http-guards.mjs";
import { createLanApi } from "./lan-api.mjs";
import { listLanInterfaces, saveLauncherConfig } from "./lan-settings.mjs";
import { createTmux, listDir, loadConfig } from "./launcher.mjs";
import { createListener } from "./listener.mjs";
import { createPtyAttach } from "./pty-attach.mjs";
import { defaultServerConfigText, SERVER_CONFIG_SCHEMA, validateServerConfigText } from "./server-config.mjs";
import { createServersApi } from "./servers-api.mjs";
import { staticFiles } from "./static-modules.mjs";
import { createTerminalsApi } from "./terminals-api.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/** @typedef {import("./http-guards.mjs").ListenerPolicy} ListenerPolicy */

const LAUNCHER_PREFIXES = [
  "/api/launch",
  "/api/tree",
  "/api/terminals",
  "/api/config",
  "/api/servers",
  "/api/server-config",
];

/**
 * @param {object} deps
 * @param {string} deps.appDir  the directory holding public/, tmux.conf and pty_bridge.py
 * @param {string} deps.configPath
 * @param {string} deps.serverConfigPath
 * @param {string} deps.tmuxSocket
 * @param {ReturnType<typeof import("./records-config.mjs").recordsFor>} deps.sessions
 * @param {boolean} deps.recording  whether this process keeps the terminal records
 * @param {string | undefined} deps.artServerUrl
 * @param {ReturnType<typeof import("./cw_feed.mjs").createFeed>} deps.feed
 * @param {(options?: { fresh?: boolean, afterStart?: boolean }) => Promise<unknown>} deps.listAgents
 * @param {import("./pty-attach.mjs").Attach} [deps.attach]
 * @param {() => import("./lan-settings.mjs").Interfaces} [deps.interfaces]
 */
export function createCockpitApp({
  appDir,
  configPath,
  serverConfigPath,
  tmuxSocket,
  sessions,
  recording,
  artServerUrl,
  feed,
  listAgents,
  attach: attachOverride,
  interfaces = () => networkInterfaces(),
}) {
  const tmux = createTmux({ socket: tmuxSocket, conf: join(appDir, "tmux.conf") });
  /** Absolute paths, resolved once at startup: a missing dependency fails loudly here, not as a 404 later. */
  const staticRoutes = staticFiles(appDir);
  /** @param {IncomingMessage} req */
  const shellAccess = (req) => policyOf(req).shellAccess;
  /** @param {IncomingMessage} req */
  const claudeAttach = (req) => policyOf(req).claudeAttach;
  const httpDeps = { readJson, requireSameOriginJsonPost, requireShellAccess, sendJson };
  const serversApi = createServersApi({ configPath: serverConfigPath, tmux, shellAccess, ...httpDeps });
  const terminalsApi = createTerminalsApi({
    configPath,
    tmux,
    ...sessions,
    shellAccess,
    claudeAttach,
    recording,
    ...httpDeps,
  });
  terminalsApi.startRecording();
  /** @type {import("./lan-server.mjs").LanController | null} */
  let lan = null;
  const lanApi = createLanApi(() => lan);
  const filesApi = createFilesApi({ ...httpDeps, configPath, isAllowed: shellAccess });
  const boardArtApi = createBoardArtApi(artServerUrl, feed, httpDeps);
  const attach = attachOverride ?? createPtyAttach({ appDir, tmuxSocket, watchAttach: terminalsApi.watchAttach });

  // Launcher API. Returns true when it handled the request.
  /**
   * @param {IncomingMessage} req
   * @param {ServerResponse} res
   * @param {URL} url
   * @returns {Promise<boolean>}
   */
  async function handleLauncherApi(req, res, url) {
    const path = url.pathname;
    if (!LAUNCHER_PREFIXES.some((prefix) => path.startsWith(prefix))) return false;
    try {
      if (path === "/api/servers") {
        await serversApi.list(req, res);
      } else if (path === "/api/servers/launch") {
        await serversApi.launch(req, res);
      } else if (path === "/api/servers/relaunch") {
        await serversApi.relaunch(req, res);
      } else if (path === "/api/server-config" && req.method !== "POST") {
        requireShellAccess(req);
        sendJson(
          res,
          200,
          await readEditorState(serverConfigPath, {
            defaultText: defaultServerConfigText(),
            schema: SERVER_CONFIG_SCHEMA,
          }),
        );
      } else if (path === "/api/server-config/validate") {
        requireSameOriginJsonPost(req);
        requireShellAccess(req);
        sendJson(res, 200, await validateServerConfigText((await readJson(req, CONFIG_BODY_MAX)).text));
      } else if (path === "/api/server-config") {
        requireSameOriginJsonPost(req);
        requireShellAccess(req);
        const { saved, validation } = await saveConfigText(
          serverConfigPath,
          (await readJson(req, CONFIG_BODY_MAX)).text,
          { validate: validateServerConfigText },
        );
        sendJson(res, saved ? 200 : 400, { saved, ...validation });
      } else if (path === "/api/launchers") {
        await terminalsApi.launchers(req, res);
      } else if (path === "/api/tree") {
        const cfg = await loadConfig(configPath);
        sendJson(res, 200, await listDir(cfg.root, url.searchParams.get("path") ?? ""));
      } else if (path === "/api/terminals") {
        await terminalsApi.list(req, res);
      } else if (path.startsWith("/api/terminals/")) {
        await terminalsApi.action(path)(req, res);
      } else if (path === "/api/launch") {
        await terminalsApi.launch(req, res);
      } else if (path === "/api/config" && req.method !== "POST") {
        // The config defines what the launcher runs (and may hold env secrets): same gate as launching.
        requireShellAccess(req);
        const { mayManageLan } = policyOf(req);
        sendJson(res, 200, {
          ...(await readEditorState(configPath)),
          lanManage: mayManageLan,
          lanInterfaces: mayManageLan ? listLanInterfaces(interfaces()) : [],
        });
      } else if (path === "/api/config/validate") {
        requireSameOriginJsonPost(req);
        requireShellAccess(req);
        sendJson(res, 200, await validateConfigText((await readJson(req, CONFIG_BODY_MAX)).text));
      } else if (path === "/api/config") {
        requireSameOriginJsonPost(req);
        requireShellAccess(req);
        const { text, lanBase } = await readJson(req, CONFIG_BODY_MAX);
        const { mayManageLan } = policyOf(req);
        const { saved, validation } = await saveLauncherConfig({ path: configPath, text, lanBase, mayManageLan, lan });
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

  /** @param {ServerResponse} res @param {URL} url */
  async function handleAgents(res, url) {
    try {
      sendJson(res, 200, await listAgents({ fresh: url.searchParams.get("fresh") === "1" }));
    } catch (e) {
      sendJson(res, 502, { error: errMessage(e) });
    }
  }

  // Counted across every listener: all viewers share the one feed.
  let cwReadOrdinal = 0;
  /** @param {ServerResponse} res @param {URL} url */
  async function handleCw(res, url) {
    const wait = url.searchParams.get("wait") === "1";
    const read = url.searchParams.get("board") === "0" ? feed.getRail : feed.get;
    cwReadOrdinal++;
    try {
      let ordinal, snapshot;
      // Another viewer can start new source refreshes while this read is waiting.
      do {
        ordinal = cwReadOrdinal;
        snapshot = await read({ wait });
      } while (wait && ordinal !== cwReadOrdinal);
      sendJson(res, 200, snapshot);
    } catch (e) {
      sendJson(res, 502, { error: errMessage(e) });
    }
  }

  /** @param {IncomingMessage} req @param {ServerResponse} res @param {URL} url @returns {Promise<boolean>} */
  async function handleApi(req, res, url) {
    if (await boardArtApi(req, res, url)) return true;
    if (url.pathname === "/api/agents") {
      await handleAgents(res, url);
      return true;
    }
    if (url.pathname === "/api/cw") {
      await handleCw(res, url);
      return true;
    }
    if (await lanApi(req, res, url)) return true;
    return (await handleLauncherApi(req, res, url)) || filesApi(req, res, url);
  }

  return {
    /** The LAN server these APIs report on and control. @param {import("./lan-server.mjs").LanController} controller */
    useLan(controller) {
      lan = controller;
    },
    /**
     * Serves the app on one address; rejects when it cannot be bound.
     * @param {ListenerPolicy} policy @param {number} port @param {string} host
     */
    async listen(policy, port, host) {
      const publicDir = join(appDir, "public");
      const listener = createListener({ policy, publicDir, staticRoutes, handleApi, listAgents, attach });
      await listener.listen(port, host);
      return listener;
    },
  };
}
