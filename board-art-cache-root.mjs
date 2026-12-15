import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { cacheError } from "./board-art-cache-fs.mjs";
import { sha256 } from "./board-art-contract.mjs";
import { parseArtOrigin } from "./board-art-transport.mjs";

/** @typedef {{canonicalOrigin:string,path:string}} BoardArtRoot */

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
