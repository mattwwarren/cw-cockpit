// How many e2e files run at once. Pure logic; run-e2e.mjs applies it and e2e-timing-reporter.mjs records it.
//
// One file per K CPUs, never fewer than MIN and never more than MAX. The files mostly wait, so more at
// once kept paying off on the 24-CPU machine that was timed (#122): 2027 s for 1 file at a time, 500 s
// for 4, 336 s for 6 and 179 s for 12, all without a failure. 12 was the most tried, hence MAX, and K
// gives 24 CPUs those 12. Other core counts are not timed: 8 CPUs get 4, and 4 or fewer get MIN.

/** Set to a positive integer to choose the concurrency yourself; it is used as given, outside the limits too. */
export const OVERRIDE_ENV = "COCKPIT_E2E_CONCURRENCY";
export const MIN = 2;
export const K = 2;
export const MAX = 12;

/**
 * A bad override throws: falling back would measure the suite at a concurrency nobody asked for.
 * @param {number} parallelism  the CPUs this process may use
 * @param {Record<string, string | undefined>} env
 * @param {{ k: number, min: number, max: number }} [limits]
 */
export function chooseConcurrency(parallelism, env, { k, min, max } = { k: K, min: MIN, max: MAX }) {
  const override = env[OVERRIDE_ENV];
  if (override !== undefined && override !== "") {
    if (!/^[1-9]\d*$/.test(override))
      throw new Error(`${OVERRIDE_ENV} must be a positive integer, got ${JSON.stringify(override)}`);
    return Number(override);
  }
  return Math.max(min, Math.min(max, Math.floor(parallelism / k)));
}

/**
 * The concurrency a `node --test` process was started with, or null when no flag set it.
 * @param {string[]} execArgv
 */
export function concurrencyFrom(execArgv) {
  const flag = execArgv.map((arg) => /^--test-concurrency=(\d+)$/.exec(arg)).find((match) => match !== null);
  return flag === undefined ? null : Number(flag[1]);
}
