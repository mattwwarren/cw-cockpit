import { execFile } from "node:child_process";
import { isJsonObject } from "./errors.mjs";
import { AGENT_MATCH, agentMatch, isClaudeSessionId } from "./public/lib/claude-agent.js";

/** Validate full Claude IDs before the feed joins sessions and allocates bindings.
 * The resolver checks short refs and counts duplicates from the original surfaces.
 * @param {typeof import("./cw-run.mjs").runCw} run
 * @returns {typeof run} */
export function withValidatedCwSessionIds(run) {
  return async (args) => {
    const data = await run(args);
    if (args[0] !== "session" || args[1] !== "list" || !Array.isArray(data)) return data;
    return data.map((row) =>
      isJsonObject(row) && row.claude_session_id != null && !isClaudeSessionId(row.claude_session_id)
        ? { ...row, claude_session_id: null }
        : row,
    );
  };
}

// One claude agents query at a time. Regular reads cache for two seconds; deliberate reads bypass
// only a completed cache value and join an already running query.
/** @param {{ run: () => Promise<unknown>, now?: () => number, ttlMs?: number }} options */
export function createAgentsReader({ run, now = Date.now, ttlMs = 2000 }) {
  /** @type {unknown} */
  let value = null;
  /** @type {number} */
  let settledAt = 0;
  /** @type {Promise<unknown> | null} */
  let inflight = null;
  /** @param {{ fresh?: boolean, afterStart?: boolean }} [options] @returns {Promise<unknown>} */
  const list = async ({ fresh = false, afterStart = false } = {}) => {
    if (afterStart && inflight) {
      const previous = inflight;
      try {
        await previous;
      } catch {
        /* the required successor still gets a new observation */
      }
      if (inflight === previous) await Promise.resolve();
      return list({ fresh: true });
    }
    if (!fresh && value !== null && now() - settledAt < ttlMs) return Promise.resolve(value);
    if (inflight) return inflight;
    let resultPromise;
    try {
      resultPromise = Promise.resolve(run());
    } catch (error) {
      resultPromise = Promise.reject(error);
    }
    const request = resultPromise.then((result) => {
      value = result;
      settledAt = now();
      return result;
    });
    inflight = request.finally(() => {
      if (inflight === wrapped) inflight = null;
    });
    const wrapped = inflight;
    return wrapped;
  };
  return { list };
}
/** Observe a bound Claude identity before upgrading; return an HTTP rejection status or zero. */
/**
 * @param {Pick<import("node:events").EventEmitter, "once" | "removeListener"> & { destroyed?: boolean} } socket
 * @param {string} id
 * @param {string | null} expectedSessionId
 * @param {(options?: { fresh?: boolean, afterStart?: boolean }) => Promise<unknown>} list
 */
export async function verifyUpgradeIdentity(socket, id, expectedSessionId, list) {
  if (expectedSessionId === null) return 0;
  if (!isClaudeSessionId(expectedSessionId)) return 403;
  let abandoned = false;
  const retire = () => {
    abandoned = true;
  };
  socket.once("close", retire);
  socket.once("end", retire);
  socket.once("error", retire);
  let agents;
  try {
    agents = await list({ fresh: true, afterStart: true });
  } catch {
    return abandoned ? -1 : 503;
  }
  socket.removeListener("close", retire);
  socket.removeListener("end", retire);
  socket.removeListener("error", retire);
  if (abandoned || socket.destroyed) return -1;
  return agentMatch(agents, id, expectedSessionId).state === AGENT_MATCH.LIVE ? 0 : 409;
}

export function createSystemAgentsReader() {
  return createAgentsReader({
    run: () =>
      new Promise((resolve, reject) => {
        execFile("claude", ["agents", "--json"], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
          if (err) return reject(err);
          try {
            resolve(JSON.parse(stdout));
          } catch (error) {
            reject(error);
          }
        });
      }),
  });
}
