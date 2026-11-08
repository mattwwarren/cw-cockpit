// Gate step: import cycles among public/features modules are a shrink-only ratchet
// (scripts/import-cycles.json). The file may only lose entries or lower counts relative to the merge
// base, and the cycles in the code must match it: no new cycle, no cycle that grows. See
// scripts/lib/import-cycles.mjs. Run with --list to print the modules of each current cycle.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cannotRun, readJsonAtMergeBase, readTree } from "./lib/git-files.mjs";
import { cycleProblems, cycleRatchet, cycles, featureGraph } from "./lib/import-cycles.mjs";
import { ratchetRegressions } from "./lib/ratchet.mjs";

const RATCHET = "scripts/import-cycles.json";
process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const files = readTree(["public/features/*.js"]);
if (files.length === 0) cannotRun("no public/features/**/*.js files found; refusing to call the import graph clean");
const found = cycles(featureGraph(files));

if (process.argv.includes("--list")) {
  for (const [i, component] of found.entries())
    console.log(`cycle-${i + 1} (${component.length}): ${component.join(" ")}`);
  process.exit(0);
}

let recorded = {};
try {
  recorded = JSON.parse(readFileSync(RATCHET, "utf8"));
} catch (err) {
  cannotRun(`cannot read ${RATCHET}: ${err.message}`);
}

const problems = [
  ...ratchetRegressions(readJsonAtMergeBase(RATCHET), recorded),
  ...cycleProblems(cycleRatchet(found), recorded),
];
if (problems.length > 0) {
  console.error("Import cycle violations (public/features):");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`import cycles: ${found.length} recorded (${found.map((c) => c.length).join(", ") || "none"} modules) OK`);
