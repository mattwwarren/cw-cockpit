// How many e2e files run at once: the choice, the runner that applies it, the launch env that makes it
// safe, and the record of it in the time budget.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { BUDGET_FILE, budgetProblem, describeMeasurement } from "../scripts/lib/e2e-budget.mjs";
import { chooseConcurrency, concurrencyFrom, MAX, MIN, OVERRIDE_ENV } from "../scripts/lib/e2e-concurrency.mjs";
import { TIMING_FILE } from "../scripts/lib/e2e-timing.mjs";
import { externalTierProblems } from "../scripts/lib/external-tier.mjs";
import { readTree } from "../scripts/lib/git-files.mjs";
import { launchEnv } from "./e2e/launch-env.mjs";
import { A, B, checkEnv, entry, MEASURED_ON, PASSING, ROOT, scratchRepos, write } from "./e2e-budget-kit.mjs";

const RUNNER = join(ROOT, "scripts", "run-e2e.mjs");
const LIMITS = { k: 4, min: 2, max: 6 };
const { repo, runReporter } = scratchRepos("cockpit-e2e-concurrency-");
const work = mkdtempSync(join(tmpdir(), "cockpit-e2e-runner-"));
after(() => rmSync(work, { recursive: true, force: true }));

// ---- the choice ----

test("concurrency: one file per k CPUs, rounded down, between the minimum and the maximum", () => {
  const chosen = (cpus) => chooseConcurrency(cpus, {}, LIMITS);
  assert.deepEqual([1, 2, 4].map(chosen), [2, 2, 2]);
  assert.deepEqual([12, 15, 16, 23].map(chosen), [3, 3, 4, 5]);
  assert.deepEqual([24, 28, 256].map(chosen), [6, 6, 6]);
});

test("concurrency: the override wins, also outside the limits", () => {
  for (const n of [1, 3, 50]) assert.equal(chooseConcurrency(16, { [OVERRIDE_ENV]: String(n) }, LIMITS), n);
});

test("concurrency: an empty override is unset, any other bad one throws and names the variable", () => {
  assert.equal(chooseConcurrency(16, { [OVERRIDE_ENV]: "" }, LIMITS), 4);
  for (const bad of ["0", "-1", "2.5", "abc"]) {
    assert.throws(
      () => chooseConcurrency(16, { [OVERRIDE_ENV]: bad }, LIMITS),
      new RegExp(`${OVERRIDE_ENV}.*"${bad}"`),
    );
  }
});

test("concurrency: the recorded limits never go below two files", () => {
  assert.equal(MIN, 2);
  assert.ok(MAX >= MIN);
  assert.equal(chooseConcurrency(1, {}), MIN);
  assert.equal(chooseConcurrency(10_000, {}), MAX);
});

test("concurrency: read back from the runner's own flags", () => {
  assert.equal(concurrencyFrom(["--test", "--test-concurrency=6"]), 6);
  assert.equal(concurrencyFrom(["--test"]), null);
});

// ---- the launch env ----

const isolation = { DISPLAY: ":9", COCKPIT_CONFIG: "/tmp/home/config.json" };
const envFor = (/** @type {Record<string, string>} */ suite, inherited = {}) =>
  launchEnv({ inherited, dir: "/tmp/home", suite, isolation });

test("launch env: the cache is in the temp home, not the operator's", () => {
  const cache = join("/tmp/home", "cache");
  assert.equal(envFor({}).XDG_CACHE_HOME, cache);
  assert.equal(envFor({}, { XDG_CACHE_HOME: "/home/me/.cache" }).XDG_CACHE_HOME, cache);
});

test("launch env: a suite may choose its cache but not the isolation", () => {
  assert.equal(envFor({ XDG_CACHE_HOME: "/tmp/suite" }).XDG_CACHE_HOME, "/tmp/suite");
  assert.throws(() => envFor({ COCKPIT_CONFIG: "/etc/x" }), /env may not override COCKPIT_CONFIG/);
  assert.deepEqual(envFor({ EXTRA: "1" }, { KEPT: "2", DISPLAY: ":0" }), {
    KEPT: "2",
    XDG_CACHE_HOME: join("/tmp/home", "cache"),
    EXTRA: "1",
    ...isolation,
  });
});

// ---- the record ----

const measured = (extra) => ({ local: { ...entry(1), measured_on: { ...MEASURED_ON, ...extra } } });

test("budget: concurrency and environment are optional and checked when present", () => {
  for (const good of [{}, { concurrency: 6 }, { environment: "docker x" }, { concurrency: 1, environment: "x" }]) {
    assert.equal(budgetProblem(measured(good)), null, JSON.stringify(good));
  }
  for (const concurrency of [0, 1.5, "6", null]) {
    assert.match(budgetProblem(measured({ concurrency })) ?? "valid", /measured_on\.concurrency must be a positive/);
  }
  for (const environment of ["", 5, null]) {
    assert.match(budgetProblem(measured({ environment })) ?? "valid", /measured_on\.environment must be a non-empty/);
  }
  assert.match(budgetProblem(measured({ concurrency: 6, hostname: "x" })) ?? "valid", /measured_on: must have exactly/);
});

test("budget: a measurement is described by its cores, concurrency and environment", () => {
  assert.equal(
    describeMeasurement({ ...MEASURED_ON, concurrency: 6, environment: "docker x" }),
    "4 cores, concurrency 6, environment docker x",
  );
  assert.equal(describeMeasurement(MEASURED_ON), "4 cores, concurrency unrecorded, environment unrecorded");
});

test("check-e2e-budget: the verdict names the budget's concurrency and this run's", () => {
  const dir = repo("verdict", { [A]: "", [BUDGET_FILE]: measured({ concurrency: 6 }) });
  const files = [{ file: A, ms: 1, launches: 1 }];
  const script = join(dir, "scripts", "check-e2e-budget.mjs");
  for (const concurrency of [6, 2]) {
    write(dir, TIMING_FILE, { total_ms: 1, success: true, measured_on: { ...MEASURED_ON, concurrency }, files });
    const r = spawnSync(process.execPath, [script], { cwd: dir, encoding: "utf8", env: checkEnv() });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /measured on Test CPU.*: 4 cores, concurrency 6, /);
    assert.match(r.stdout, new RegExp(`; this run: 4 cores, concurrency ${concurrency}, `));
  }
});

test("budget: the repo's local entry says at what concurrency and where it was measured", () => {
  const { local } = JSON.parse(readFileSync(join(ROOT, BUDGET_FILE), "utf8"));
  assert.ok(Number.isSafeInteger(local.measured_on.concurrency), "concurrency");
  assert.equal(typeof local.measured_on.environment, "string");
});

// ---- the runner ----

const runner = (cwd, args, env = {}) =>
  spawnSync(process.execPath, [RUNNER, ...args], { cwd, encoding: "utf8", env: checkEnv(env) });

/** A test that passes only while the other file runs too: each leaves its marker, then waits for the other's. */
const meets = (mine, other) => `import { existsSync, writeFileSync } from "node:fs";
import { test } from "node:test";
test("meets the other file", async () => {
  writeFileSync("${mine}", "");
  const deadline = Date.now() + 20_000;
  while (!existsSync("${other}")) {
    if (Date.now() > deadline) throw new Error("ran alone");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
});
`;

test("runner: runs files at once and says how many", () => {
  write(work, "a.mjs", meets("a.here", "b.here"));
  write(work, "b.mjs", meets("b.here", "a.here"));
  const r = runner(work, ["--test", "a.mjs", "b.mjs"], { [OVERRIDE_ENV]: "2" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^e2e concurrency: 2 files at once \(\d+ CPUs/m);
});

test("runner: a failing file fails the run", () => {
  write(work, "bad.mjs", 'import { test } from "node:test";\ntest("bad", () => { throw new Error("no"); });\n');
  assert.equal(runner(work, ["--test", "bad.mjs"]).status, 1);
});

test("runner: a bad override exits 2 and runs nothing", () => {
  write(work, "ran.mjs", 'console.log("it ran");\n');
  const r = runner(work, ["ran.mjs"], { [OVERRIDE_ENV]: "many" });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, new RegExp(OVERRIDE_ENV));
  assert.doesNotMatch(r.stdout, /it ran/);
});

test("runner: a child killed by a signal is a failure", () => {
  write(work, "killed.mjs", 'process.kill(process.pid, "SIGKILL");\nsetInterval(() => {}, 1000);\n');
  assert.equal(runner(work, ["killed.mjs"]).status, 1);
});

for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM"])) {
  test(`runner: ${signal} reaches the child, whose exit code is kept`, { timeout: 30_000 }, async (t) => {
    write(
      work,
      `${signal}.mjs`,
      `process.on("${signal}", () => process.exit(7));\nsetTimeout(() => process.exit(9), 20_000);\nconsole.log("ready");\n`,
    );
    const child = spawn(process.execPath, [RUNNER, `${signal}.mjs`], { cwd: work, env: checkEnv() });
    t.after(() => child.kill("SIGKILL")); // a failed test must not wait for it
    let out = "";
    for await (const chunk of child.stdout) {
      out += chunk;
      if (out.includes("ready")) break;
    }
    const exited = once(child, "exit");
    child.kill(signal);
    assert.deepEqual(await exited, [7, null]);
  });
}

test("reporter: the concurrency that ran is recorded, and absent when no flag set it", () => {
  const files = { [A]: PASSING, [B]: PASSING };
  const { r, timing } = runReporter("through-runner", files, { runner: true, env: { [OVERRIDE_ENV]: "3" } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(timing.measured_on.concurrency, 3);
  assert.equal("concurrency" in runReporter("no-runner", files).timing.measured_on, false);
});

// ---- the wiring ----

test("wiring: test:e2e goes through the runner, and the external-tier check still reads its targets", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(scripts["test:e2e"], /^node scripts\/run-e2e\.mjs --test .*test\/e2e\/\*\.e2e\.mjs$/);
  const files = readTree(["*.mjs", "*.js", "*.cjs"]);
  const gateScript = readFileSync(join(ROOT, "scripts", "ci-local.sh"), "utf8");
  assert.deepEqual(externalTierProblems({ files, scripts, gateScript }), []);
  const tier = "test/external/*.external.mjs";
  const pointed = { ...scripts, "test:e2e": scripts["test:e2e"].replace("test/e2e/*.e2e.mjs", tier) };
  const [problem] = externalTierProblems({ files, scripts: pointed, gateScript });
  assert.match(problem ?? "clean", /the gate runs the external tier: /);
});
