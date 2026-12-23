// /api/lan (what the LAN listener is doing), /api/lan/url (its address with the token) and /api/lan/off.
// Any page may ask for the status; the URL and turning off belong to a listener that may manage LAN access.

import { errorBody, policyOf, readJson, requireSameOriginJsonPost, sendJson } from "./http-guards.mjs";
import { RequestError } from "./launcher.mjs";
import { LAN_MANAGE_DENIED } from "./public/lib/lan.js";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */

/** @param {IncomingMessage} req */
function requireGet(req) {
  if (req.method !== "GET") throw new RequestError("GET required", 405);
}

/** @param {IncomingMessage} req */
function requireManage(req) {
  if (!policyOf(req).mayManageLan) throw new RequestError(LAN_MANAGE_DENIED, 403);
}

/**
 * @param {() => import("./lan-server.mjs").LanController | null} getLan  null in a server without LAN access
 * @returns {(req: IncomingMessage, res: ServerResponse, url: URL) => Promise<boolean>}
 */
export function createLanApi(getLan) {
  /** @param {IncomingMessage} req @returns {{ manage: boolean } & import("./lan-server.mjs").LanStatus} */
  function status(req) {
    requireGet(req);
    const lan = getLan();
    if (!lan) return { manage: false, state: "off" };
    const { error, ...shown } = lan.status();
    if (!policyOf(req).mayManageLan) return { manage: false, ...shown };
    return { manage: true, ...shown, ...(error ? { error } : {}) };
  }

  /** @param {IncomingMessage} req */
  function lanUrl(req) {
    requireGet(req);
    requireManage(req);
    const url = getLan()?.url();
    if (!url) throw new RequestError("LAN access is off", 404);
    return { url };
  }

  /** @param {IncomingMessage} req */
  async function turnOff(req) {
    requireSameOriginJsonPost(req);
    requireManage(req);
    await readJson(req);
    const lan = getLan();
    if (!lan) throw new RequestError("LAN access is managed by the desktop app", 404);
    const problem = await lan.turnOff();
    if (problem) throw new RequestError(problem, 500);
    return { state: "off" };
  }

  /** @type {Record<string, (req: IncomingMessage) => unknown>} */
  const routes = { "/api/lan": status, "/api/lan/url": lanUrl, "/api/lan/off": turnOff };
  return async function lanApi(req, res, url) {
    const route = routes[url.pathname];
    if (!route) return false;
    try {
      sendJson(res, 200, await route(req));
    } catch (err) {
      const [code, body] = errorBody(err);
      sendJson(res, code, body);
    }
    return true;
  };
}
