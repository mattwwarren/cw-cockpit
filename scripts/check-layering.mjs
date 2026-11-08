// Gate step: front-end layering (lib <- core <- features <- app). See scripts/lib/layering.mjs.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cannotRun, readTree } from "./lib/git-files.mjs";
import { layeringViolations } from "./lib/layering.mjs";

process.chdir(join(dirname(fileURLToPath(import.meta.url)), ".."));

const files = readTree(["public/*.js"]);
if (files.length === 0) cannotRun("no public/**/*.js files found to check; refusing to call the layering clean");

const problems = layeringViolations(files);
if (problems.length > 0) {
  console.error("Layering violations (lib <- core <- features <- app):");
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`layering: ${files.length} files OK`);
