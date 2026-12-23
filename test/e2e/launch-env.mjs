// The environment of a launched app: what it inherits, then the suite's own switches, then the isolation.

import { join } from "node:path";

/**
 * The cache (board art, fontconfig, shaders) defaults into the temp home, so launches running at the
 * same time share none and none is the operator's; a suite that tests the cache may choose its own.
 * The isolation is never the suite's to change: a clash would let a test reach the operator's storage,
 * config or tmux.
 * @param {{ inherited: NodeJS.ProcessEnv, dir: string, suite?: Record<string, string>, isolation: Record<string, string> }} parts
 *   `dir` is the launch's temp home
 * @returns {NodeJS.ProcessEnv}
 */
export function launchEnv({ inherited, dir, suite = {}, isolation }) {
  for (const key of Object.keys(suite)) {
    if (key in isolation) throw new Error(`launchCockpit env may not override ${key}`);
  }
  return { ...inherited, XDG_CACHE_HOME: join(dir, "cache"), ...suite, ...isolation };
}
