// Gate step: no source file over 400 lines, except files recorded in scripts/size-budget.json,
// which may only shrink. The ratchet file itself is compared with the merge base so it cannot
// be edited upward to make a failure disappear.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cannotRun, readTree } from "./lib/git-files.mjs";
import { ratchetRegressions } from "./lib/ratchet.mjs";
import { sizeViolations } from "./lib/size-budget.mjs";

const RATCHET = "scripts/size-budget.json";
process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const EXCLUDED = ["test/fixtures/", "docs/", "node_modules/", ".superpowers/", ".claude/worktrees/"];
const files = readTree(
  ["*.mjs", "*.js", "*.cjs", "*.mts", "*.cts", "*.jsx", "*.ts", "*.tsx", "*.css", "*.html", "*.py", "*.sh"],
  (path) => !EXCLUDED.some((prefix) => path.startsWith(prefix)),
).map(({ path, text }) => ({ path, lines: text.split("\n").length - (text.endsWith("\n") ? 1 : 0) }));

let head = {};
try {
  head = JSON.parse(readFileSync(RATCHET, "utf8"));
} catch (err) {
  cannotRun(`cannot read ${RATCHET}: ${err.message}`);
}

const git = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** The ratchet file as it was at the merge base with origin/main; null when it did not exist yet. */
function baseRatchet() {
  let base = "";
  try {
    base = git("merge-base", "HEAD", "origin/main").trim();
  } catch {
    cannotRun("cannot find the merge base to check the size ratchet against; fetch origin/main");
  }
  try {
    if (!git("ls-tree", base, "--", RATCHET).trim()) return null;
    return JSON.parse(git("show", `${base}:${RATCHET}`));
  } catch (err) {
    return cannotRun(`cannot read ${RATCHET} at merge base ${base}: ${err.message.split("\n")[0]}`);
  }
}

const problems = [...ratchetRegressions(baseRatchet(), head), ...sizeViolations(files, head)];
if (problems.length > 0) {
  console.error("Size budget violations:");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`size budget: ${files.length} files OK`);
