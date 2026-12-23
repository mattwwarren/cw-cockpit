// `pnpm test:e2e`: runs `node <arguments>` with a test concurrency chosen from this machine's CPUs (see
// lib/e2e-concurrency.mjs). The `--test` flag and the file glob stay in package.json, where the
// external-tier check reads them.
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { chooseConcurrency, OVERRIDE_ENV } from "./lib/e2e-concurrency.mjs";
import { cannotRun } from "./lib/git-files.mjs";

const cpus = availableParallelism();
let concurrency = 0;
try {
  concurrency = chooseConcurrency(cpus, process.env);
} catch (err) {
  cannotRun(err.message);
}
console.log(`e2e concurrency: ${concurrency} files at once (${cpus} CPUs; ${OVERRIDE_ENV} overrides)`);

const child = spawn(process.execPath, [`--test-concurrency=${concurrency}`, ...process.argv.slice(2)], {
  stdio: "inherit",
});
// Stay alive until the child has cleaned up its displays, tmux servers and temp dirs.
for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) process.on(signal, () => child.kill(signal));
child.on("exit", (code) => process.exit(code ?? 1));
