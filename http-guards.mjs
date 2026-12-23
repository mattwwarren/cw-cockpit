// The request plumbing every API shares: JSON in and out, error answers, and the guards. What a request
// may do depends on the listener it came in through, so the guards read that listener's policy from the
// request (`policyOf`) and never from process globals.

import { timingSafeEqual } from "node:crypto";
import { errCode, errMessage, errStderr, isJsonObject } from "./errors.mjs";
import { RequestError } from "./launcher.mjs";

/** @typedef {import("node:http").IncomingMessage} IncomingMessage */
/** @typedef {import("node:http").ServerResponse} ServerResponse */
/**
 * What one listener serves and to whom.
 * @typedef {object} ListenerPolicy
 * @property {Set<string>} allowedHosts  the Host headers it answers (blocks DNS rebinding)
 * @property {Set<string>} allowedOrigins  the Origins its POSTs and upgrades accept
 * @property {string} token
 * @property {boolean} shellAccess  terminals, launching, config, notes and previews
 * @property {boolean} claudeAttach  attaching to Claude sessions
 * @property {boolean} mayManageLan  changing the LAN settings and reading the LAN URL
 */

// A 64KB config as JSON-escaped text; the default 4KB body cap would reject real configs.
export const CONFIG_BODY_MAX = 256 * 1024;

/** @type {WeakMap<IncomingMessage, ListenerPolicy>} */
const policies = new WeakMap();

/** The listener's first act on a request. @param {IncomingMessage} req @param {ListenerPolicy} policy */
export function bindPolicy(req, policy) {
  policies.set(req, policy);
}

/** @param {IncomingMessage} req @returns {ListenerPolicy} */
export function policyOf(req) {
  const policy = policies.get(req);
  if (!policy) throw new Error("the request has no listener policy");
  return policy;
}

/** @param {unknown} candidate @param {string} token */
export function tokenMatches(candidate, token) {
  if (typeof candidate !== "string") return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * @param {ServerResponse} res
 * @param {number} status
 * @param {unknown} body
 */
export function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  res.end(JSON.stringify(body));
}

/**
 * @param {IncomingMessage} req
 * @param {number} [max]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readJson(req, max = 4096) {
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
export function requireSameOriginJsonPost(req) {
  if (req.method !== "POST") throw new RequestError("POST required", 405);
  if (!(req.headers["content-type"] ?? "").startsWith("application/json"))
    throw new RequestError("content-type must be application/json", 415);
  if (!policyOf(req).allowedOrigins.has(req.headers.origin ?? "")) throw new RequestError("bad origin", 403);
}

/** @param {IncomingMessage} req */
export function requireShellAccess(req) {
  if (!policyOf(req).shellAccess) {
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
export function errorBody(err) {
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
