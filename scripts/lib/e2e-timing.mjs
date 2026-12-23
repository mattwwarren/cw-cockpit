// What an e2e run cost, read from node:test runner events: wall time and app launches per file, and
// the run's total. Pure logic; e2e-timing-reporter.mjs feeds it and check-e2e-budget.mjs judges it.
import { relative, resolve } from "node:path";

/**
 * @typedef {{ os: string, cpu: string, cores: number, node: string, date: string, concurrency?: number, environment?: string }} MeasuredOn
 * @typedef {{ file: string, ms: number, launches: number }} FileTiming
 * @typedef {{ total_ms: number | null, success: boolean | null, files: FileTiming[] }} Timing
 */

/** The line the e2e harness writes to stderr for every app launch. */
export const LAUNCH_MARKER = "cockpit-e2e:launch";
export const TIMING_FILE = "test-results/e2e-timing.json";

/**
 * Collects a run's events. `take` returns true for an event the reader should not see (a launch marker).
 * @param {string} cwd  the directory the runner was started in
 */
export function createTiming(cwd) {
  /** @type {Map<string, number>} */
  const times = new Map();
  /** @type {Map<string, number>} */
  const launches = new Map();
  /** @type {number | null} */
  let total_ms = null;
  /** @type {boolean | null} */
  let success = null;
  const key = (/** @type {string} */ file) => relative(cwd, resolve(cwd, file));

  return {
    /** @param {{ type: string, data?: any }} event */
    take({ type, data }) {
      if (type === "test:stderr" && data.message === `${LAUNCH_MARKER}\n`) {
        launches.set(key(data.file), (launches.get(key(data.file)) ?? 0) + 1);
        return true;
      }
      // The runner reports each file as a test named by its own path; its duration is the process's wall time.
      if (type === "test:complete" && data.nesting === 0 && resolve(cwd, data.name) === data.file) {
        times.set(key(data.file), Math.round(data.details.duration_ms));
      }
      // Each file has a summary too; only the run's own has no file.
      if (type === "test:summary" && data.file === undefined) {
        total_ms = Math.round(data.duration_ms);
        success = data.success;
      }
      return false;
    },
    /** @returns {Timing} */
    result() {
      const files = [...times.keys()]
        .sort()
        .map((file) => ({ file, ms: times.get(file) ?? 0, launches: launches.get(file) ?? 0 }));
      return { total_ms, success, files };
    },
  };
}

const seconds = (/** @type {number} */ ms) => `${(ms / 1000).toFixed(1)}s`;
const row = (/** @type {FileTiming} */ { file, ms, launches }) =>
  `${seconds(ms).padStart(9)}  launches ${launches}  ${file}`;

/**
 * Every file, then the slowest ones, then the total on the last line.
 * @param {Timing} timing
 * @param {number} [top]
 */
export function formatReport({ files, total_ms }, top = 10) {
  const slowest = files.toSorted((a, b) => b.ms - a.ms).slice(0, top);
  const launches = files.reduce((sum, file) => sum + file.launches, 0);
  return [
    "e2e timing: per file (wall)",
    ...files.map(row),
    `e2e timing: ${slowest.length} slowest of ${files.length} files`,
    ...slowest.map(row),
    total_ms === null
      ? "e2e timing: total unknown (no run-level test:summary event)"
      : `e2e timing: total ${seconds(total_ms)} wall (${total_ms} ms), ${launches} app launches`,
  ].join("\n");
}

/**
 * Why a run's total says nothing about the budget, or null when it can be judged.
 * @param {Timing & { measured_on: MeasuredOn }} timing
 * @param {string[]} expectedFiles
 * @returns {string | null}
 */
export function unjudgeable({ total_ms, success, files, measured_on }, expectedFiles) {
  if (typeof total_ms !== "number") {
    return `no run-level test:summary event (Node ${measured_on.node}): the run did not finish, or this Node does not emit it. Supported: Node >=22.12 (package.json engines). Not judged.`;
  }
  if (success !== true) return "the e2e run failed; not judged against the budget";
  const ran = new Set(files.map(({ file }) => file));
  const missing = expectedFiles.filter((file) => !ran.has(file));
  const unexpected = [...ran].filter((file) => !expectedFiles.includes(file));
  const [odd] = [...missing, ...unexpected].sort();
  if (odd !== undefined) {
    return `partial e2e run (${ran.size} of ${expectedFiles.length} files, first missing or unexpected: ${odd}); not judged against the budget`;
  }
  return null;
}
