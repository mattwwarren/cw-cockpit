import { createBoardArtCache } from "./board-art-cache.mjs";
import { isHash, safePath } from "./board-art-contract.mjs";
import { parseArtOrigin } from "./board-art-transport.mjs";

const PREFIX = "/api/board-art/";
const INDEX_PATH = `${PREFIX}index.json`;

/** @param {string} value */
function failure(value) {
  return Buffer.from(value, "utf8");
}

/** @param {string|undefined} artUrl */
export function createBoardArtApi(artUrl) {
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
    const valid = index || Boolean(parsed && isHash(parsed[1]) && safePath(parsed[2] ?? ""));
    const query = raw.includes("?") ? raw.slice(raw.indexOf("?") + 1) : "";
    if (
      !valid ||
      raw.includes("#") ||
      url.searchParams.getAll("t").length !== 1 ||
      query.split("&").some((part) => !part.startsWith("t="))
    ) {
      reply(404, failure("not found"));
      return true;
    }
    if (req.method !== "GET") {
      reply(405, failure("method not allowed"), { Allow: "GET" });
      return true;
    }
    if (!parseArtOrigin(artUrl)) {
      reply(404, failure("not found"));
      return true;
    }
    try {
      if (!cache) cache = createBoardArtCache({ artUrl });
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
    } catch {
      reply(503, failure("unavailable"));
    }
    return true;
  };
}
