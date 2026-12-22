// Gate step: the merge gate runs no external test, and the external tier imports no gate-only kit.
// See scripts/lib/external-tier.mjs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { externalTierProblems } from "./lib/external-tier.mjs";
import { cannotRun, readTree } from "./lib/git-files.mjs";
import { runGate } from "./lib/run-gate.mjs";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const files = readTree(["*.mjs", "*.js", "*.cjs"]);
if (files.length === 0) cannotRun("no JavaScript files found; refusing to call the external tier clean");

let scripts;
let gateScript = "";
try {
  scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  gateScript = readFileSync("scripts/ci-local.sh", "utf8");
} catch (err) {
  cannotRun(`cannot read what the gate runs: ${err.message}`);
}
if (!scripts || !gateScript.trim()) cannotRun("package.json scripts or scripts/ci-local.sh is empty");

runGate({
  heading: "External test tier violations",
  problems: externalTierProblems({ files, scripts, gateScript }),
  ok: `external tier: ${files.length} files OK`,
});
