import { createBoardArtCache } from "./board-art-cache.mjs";
import { isHash, safePath } from "./board-art-contract.mjs";
import { createBoardArtLive } from "./board-art-live.mjs";
import { createLiveCache } from "./board-art-live-cache.mjs";
import { createBoardArtTransport, parseArtOrigin } from "./board-art-transport.mjs";
import { RequestError } from "./launcher.mjs";

const PREFIX = "/api/board-art/";
const INDEX_PATH = `${PREFIX}index.json`;
const DEMAND_PATH = `${PREFIX}demand`;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const JSON_TYPE = "application/json; charset=utf-8";

/** @typedef {Pick<ReturnType<typeof import("./cw_feed.mjs").createFeed>,"snapshot"|"onRosterSettlement">} Feed */
/** @typedef {import('node:http').IncomingMessage} Request */

/** @param {string} value */
function failure(value) {
  return Buffer.from(value, "utf8");
}

/**
 * @param {string|undefined} artUrl
 * @param {Feed} feed
 * @param {{readJson:(req:Request,max:number)=>Promise<Record<string,unknown>>,requireSameOriginJsonPost:(req:Request)=>void}} http
 */
export function createBoardArtApi(artUrl, feed, { readJson, requireSameOriginJsonPost }) {
  const origin = parseArtOrigin(artUrl);
  /** @type {ReturnType<typeof createBoardArtTransport>|null} */ let transport = null;
  /** @type {ReturnType<typeof createBoardArtLive>|null} */ let live = null;
  /** @type {ReturnType<typeof createBoardArtCache>|null} */
  let cache = null;
  /** @param {import('node:http').IncomingMessage} req @param {import('node:http').ServerResponse} res @param {URL} url */
  return async (req, res, url) => {
    const raw = req.url ?? "";
    const rawPath = raw.split(/[?#]/, 1)[0] ?? "";
    const literalPrefix = rawPath.startsWith(PREFIX);
    if (!literalPrefix && !url.pathname.startsWith(PREFIX)) return false;
    const headers = {
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "no-store",
    };
    /** @param {number} status @param {Buffer} body @param {import('node:http').OutgoingHttpHeaders} [extra] */
    const reply = (status, body, extra = {}) => {
      res.writeHead(status, { ...headers, ...extra });
      res.end(body);
    };
    /** @type {RegExpExecArray|null} */
    const parsed = literalPrefix ? /^([^/?#]+)\/([^?#]+)$/.exec(rawPath.slice(PREFIX.length)) : null;
    const index = rawPath === INDEX_PATH;
    const demand = rawPath === DEMAND_PATH;
    const family = literalPrefix
      ? /^family\/([a-f0-9]{16})\/(metadata\.json|[0-3]\.png)$/.exec(rawPath.slice(PREFIX.length))
      : null;
    const valid = index || demand || family || Boolean(parsed && isHash(parsed[1]) && safePath(parsed[2] ?? ""));
    const query = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : "";
    if (!valid || raw.includes("#") || url.searchParams.getAll("t").length !== 1 || !/^t=[^&]+$/.test(query)) {
      reply(404, failure("not found"));
      return true;
    }
    const method = demand ? "POST" : "GET";
    if (req.method !== method) {
      reply(405, failure("method not allowed"), { Allow: method });
      return true;
    }
    try {
      if (demand) {
        requireSameOriginJsonPost(req);
        if (req.headers.origin !== `http://${req.headers.host}`) throw new RequestError("invalid origin", 403);
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers["content-type"] ?? ""))
          throw new RequestError("invalid content type", 415);
        const { lease, visible, ...extra } = await readJson(req, 256);
        if (typeof lease !== "string" || !UUID.test(lease) || typeof visible !== "boolean" || Object.keys(extra).length)
          throw new RequestError("invalid lease");
        if (origin && visible && !live) {
          transport ??= createBoardArtTransport({ artUrl: origin });
          cache ??= createBoardArtCache({ transport });
          if (cache.disk)
            live = createBoardArtLive({
              feed,
              cache: createLiveCache(cache.disk),
              transport,
              profiles: cache.profiles,
            });
        }
        const ready = live ? live.demand(lease, visible) : [];
        if (!ready) reply(429, failure("too many leases"));
        else reply(200, Buffer.from(JSON.stringify({ ready })), { "Content-Type": JSON_TYPE });
        return true;
      }
      if (!origin) {
        reply(404, failure("not found"));
        return true;
      }
      if (family) {
        const bytes = await live?.read(family[1], family[2]);
        if (bytes) reply(200, bytes, { "Content-Type": family[2] === "metadata.json" ? JSON_TYPE : "image/png" });
        else reply(404, failure("not found"));
        return true;
      }
      transport ??= createBoardArtTransport({ artUrl: origin });
      cache ??= createBoardArtCache({ transport });
      if (index) {
        const value = await cache.index();
        if (!value) {
          reply(503, failure("unavailable"));
          return true;
        }
        reply(200, Buffer.from(JSON.stringify(value), "utf8"), { "Content-Type": "application/json; charset=utf-8" });
        return true;
      }
      if (!parsed) {
        reply(404, failure("not found"));
        return true;
      }
      const bytes = await cache.read(parsed[1], parsed[2]);
      if (!bytes) {
        reply(404, failure("not found"));
        return true;
      }
      reply(200, bytes, {
        "Content-Type": parsed[2].endsWith(".json") ? "application/json; charset=utf-8" : "image/png",
      });
    } catch (error) {
      if (error instanceof RequestError) reply(error.status, failure("invalid request"));
      else if (family) reply(404, failure("not found"));
      else reply(503, failure("unavailable"));
    }
    return true;
  };
}
