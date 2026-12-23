// Shared by the e2e budget and concurrency tests: recorded-looking entries, and throwaway repos holding
// the real scripts.
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after } from "node:test";
import { fileURLToPath } from "node:url";
import { BUDGET_FILE } from "../scripts/lib/e2e-budget.mjs";
import { TIMING_FILE } from "../scripts/lib/e2e-timing.mjs";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const MEASURED_ON = { os: "Linux 1.0", cpu: "Test CPU", cores: 4, node: "v24.0.0", date: "2026-01-02" };
export const A = "test/e2e/a.e2e.mjs";
export const B = "test/e2e/b.e2e.mjs";
/** A test file that passes. */
export const PASSING = 'import { test } from "node:test";\ntest("ok", () => {});\n';

export const entry = (/** @type {any} */ total_ms, /** @type {any} */ tolerance_pct = 25) => ({
  total_ms,
  tolerance_pct,
  measured_on: MEASURED_ON,
});

/** No GIT_* (a git hook's), no GITHUB_ACTIONS (CI's own) and no NODE_TEST_CONTEXT (this runner's), then `extra`. */
export function checkEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  delete env.GITHUB_ACTIONS;
  delete env.NODE_TEST_CONTEXT;
  return { ...env, ...extra };
}
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: checkEnv(), encoding: "utf8", stdio: "pipe" });

export function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof content === "string" ? content : JSON.stringify(content));
}

/** A temp directory for one test file's repos, removed after its tests. */
export function scratchRepos(prefix) {
  const work = mkdtempSync(join(tmpdir(), prefix));
  after(() => rmSync(work, { recursive: true, force: true }));

  /** A repo holding the real scripts and `files`, with origin/main pointing at its only commit. */
  function repo(name, files) {
    const dir = join(work, name);
    mkdirSync(dir, { recursive: true });
    cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
    rmSync(join(dir, BUDGET_FILE), { force: true }); // the repo's own budget is not part of the scenario
    for (const [path, content] of Object.entries(files)) write(dir, path, content);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    return dir;
  }

  /** Runs `files` with the timing reporter: under `node --test`, or through scripts/run-e2e.mjs with `runner`. */
  function runReporter(name, files, { stale = false, runner = false, env = {} } = {}) {
    const dir = repo(name, files);
    if (stale) write(dir, TIMING_FILE, "stale");
    const reporter = `--test-reporter=${join(dir, "scripts", "e2e-timing-reporter.mjs")}`;
    const through = runner ? [join(dir, "scripts", "run-e2e.mjs")] : [];
    const r = spawnSync(process.execPath, [...through, "--test", reporter, ...Object.keys(files)], {
      cwd: dir,
      encoding: "utf8",
      env: checkEnv(env),
    });
    return { r, timing: JSON.parse(readFileSync(join(dir, TIMING_FILE), "utf8")) };
  }

  return { repo, runReporter };
}
