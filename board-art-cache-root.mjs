import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { cacheError } from "./board-art-cache-fs.mjs";
import { parseArtOrigin } from "./board-art-transport.mjs";

/** @typedef {{canonicalOrigin:string,path:string}} BoardArtRoot */

/** Resolve the stable private cache location without touching the filesystem. @param {unknown} origin @param {NodeJS.ProcessEnv} [env] @returns {BoardArtRoot|null} */
export function boardArtRoot(origin, env = process.env) {
  const canonicalOrigin = parseArtOrigin(origin);
  if (!canonicalOrigin) return null;
  const home = env.HOME || homedir();
  const xdg = env.XDG_CACHE_HOME;
  const hasXdgOverride = Object.hasOwn(env, "XDG_CACHE_HOME");
  const base = hasXdgOverride
    ? typeof xdg === "string" && isAbsolute(xdg)
      ? xdg
      : null
    : process.platform === "darwin"
      ? join(home, "Library", "Caches")
      : join(home, ".cache");
  if (!base || !isAbsolute(base)) throw cacheError("invalid-input", "no absolute user cache directory is available");
  const key = createHash("sha256").update(Buffer.from(canonicalOrigin, "utf8")).digest("hex");
  return { canonicalOrigin, path: join(base, "cw-cockpit", "board-art", key) };
}
