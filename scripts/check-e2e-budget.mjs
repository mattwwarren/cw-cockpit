// Gate step: compares the e2e run that just finished with the time budget in scripts/e2e-budget.json (a
// measured total plus a tolerance). Report only, by operator decision (#122): a run over the limit warns
// and exits 0, and #125 may turn enforcement on. A run at another concurrency than the budget's is not
// judged. Bad input is never a pass: a run that failed, was partial or has no total, or a malformed
// budget, exits 2. check-ratchets.mjs stops the budget itself from being raised.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUDGET_FILE,
  budgetProblem,
  describeMeasurement,
  limitMs,
  sameConcurrency,
  selectEntry,
} from "./lib/e2e-budget.mjs";
import { TIMING_FILE, unjudgeable } from "./lib/e2e-timing.mjs";
import { cannotRun } from "./lib/git-files.mjs";

const E2E_DIR = "test/e2e";
process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

function readJson(path, hint = "") {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return cannotRun(`cannot read ${path}: ${err.message}${hint}`);
  }
}

const timing = readJson(TIMING_FILE, "; run pnpm test:e2e first");
const budget = readJson(BUDGET_FILE);
const invalid = budgetProblem(budget);
if (invalid !== null) cannotRun(`${BUDGET_FILE}: ${invalid}`);

// The same files as the glob in package.json's test:e2e.
const expected = readdirSync(E2E_DIR)
  .filter((name) => name.endsWith(".e2e.mjs"))
  .map((name) => `${E2E_DIR}/${name}`);
const reason = unjudgeable(timing, expected);
if (reason !== null) cannotRun(reason);

const name = selectEntry(budget, process.env);
const entry = budget[name];
const limit = limitMs(entry);
const total = timing.total_ms;
const on = entry.measured_on;
const source = `budget ${entry.total_ms} ms + ${entry.tolerance_pct}%, measured on ${on.cpu}, ${on.date}: ${describeMeasurement(on)}; this run: ${describeMeasurement(timing.measured_on)}`;
if (!sameConcurrency(on, timing.measured_on)) {
  console.log(
    `e2e time budget (${name}): total ${total} ms, not judged: only a run at the budget's own concurrency is (${source})`,
  );
} else if (total > limit) {
  console.warn(
    `WARNING: e2e time budget exceeded (report only):\n  ${name}: total ${total} ms > limit ${limit} ms (${source}). Do less work per run; ${BUDGET_FILE} may only shrink.`,
  );
} else {
  console.log(`e2e time budget (${name}): ${total} ms within limit ${limit} ms (${source})`);
}
