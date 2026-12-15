import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { sha256 } from "./board-art-contract.mjs";
import { parseArtOrigin } from "./board-art-transport.mjs";
import { errCode } from "./errors.mjs";

/** @typedef {{canonicalOrigin:string,path:string}} BoardArtRoot */
/** @typedef {Error & {code:string,reason:string,callbackError?:unknown,finalizationError?:Error}} CacheError */

/** @param {unknown} reason @param {string} message @param {unknown} [cause] */
export function cacheError(reason, message, cause) {
  const error = new Error(message, cause === undefined ? undefined : { cause });
  return /** @type {CacheError} */ (Object.assign(error, { code: "BOARD_ART_CACHE_UNAVAILABLE", reason }));
}

/** @param {unknown} error @param {string} message */
export function storageError(error, message) {
  return errCode(error) === "BOARD_ART_CACHE_UNAVAILABLE" ? error : cacheError("storage", message, error);
}

/** Resolve the stable private cache location without touching the filesystem. @param {unknown} origin @param {NodeJS.ProcessEnv} [env] @returns {BoardArtRoot|null} */
export function boardArtRoot(origin, env = process.env) {
  const canonicalOrigin = parseArtOrigin(origin);
  if (!canonicalOrigin) return null;
  const xdg = env.XDG_CACHE_HOME;
  const home = env.HOME || homedir();
  const base = xdg && isAbsolute(xdg) ? xdg : join(home, process.platform === "darwin" ? "Library/Caches" : ".cache");
  if (!isAbsolute(base)) throw cacheError("invalid-input", "no absolute user cache directory is available");
  const key = sha256(Buffer.from(canonicalOrigin, "utf8"));
  return { canonicalOrigin, path: join(base, "cw-cockpit", "board-art", key) };
}
