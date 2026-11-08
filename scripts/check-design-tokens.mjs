// Gate step: raw colours, font-size px and z-index numbers live only in public/styles/tokens.css.
// See scripts/lib/design-tokens.mjs for the rules.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { inTokenScope, tokenViolations } from "./lib/design-tokens.mjs";
import { cannotRun, readTree } from "./lib/git-files.mjs";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const files = readTree(["public/*.css", "public/*.js", "public/*.html"], inTokenScope);
if (files.length === 0) cannotRun("no public/ files found to check; refusing to call the design tokens clean");

const problems = tokenViolations(files);
if (problems.length > 0) {
  console.error("Design token violations:");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`design tokens: ${files.length} files OK`);
