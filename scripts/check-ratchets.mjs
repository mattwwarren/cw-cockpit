// Gate step: the axe allowlist (test/e2e/axe-allowlist.json) may only lose entries relative to the
// merge base, so a failing accessibility check cannot be silenced by recording it. (The size
// ratchet has its own step, check-size-budget.mjs, because it also needs the file sizes.)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { allowRatchet } from "./lib/axe-allowlist.mjs";
import { cannotRun, readJsonAtMergeBase } from "./lib/git-files.mjs";
import { ratchetRegressions } from "./lib/ratchet.mjs";

const ALLOWLIST = "test/e2e/axe-allowlist.json";
process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

let head = [];
try {
  head = JSON.parse(readFileSync(ALLOWLIST, "utf8"));
} catch (err) {
  cannotRun(`cannot read ${ALLOWLIST}: ${err.message}`);
}
if (!Array.isArray(head)) cannotRun(`${ALLOWLIST} must be a JSON array`);

const base = readJsonAtMergeBase(ALLOWLIST);
if (base !== null && !Array.isArray(base)) cannotRun(`${ALLOWLIST} at the merge base must be a JSON array`);
const problems = ratchetRegressions(base === null ? null : allowRatchet(base), allowRatchet(head));
if (problems.length > 0) {
  console.error("Ratchet violations:");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`ratchets: ${ALLOWLIST} OK (${head.length} recorded)`);
