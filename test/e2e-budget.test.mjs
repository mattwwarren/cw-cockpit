// The e2e timing report and its time budget: the pure logic, then the real check scripts and the real
// reporter end to end in throwaway repos.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { BUDGET_FILE, budgetProblem, budgetRegressions, limitMs, selectEntry } from "../scripts/lib/e2e-budget.mjs";
import { createTiming, formatReport, LAUNCH_MARKER, TIMING_FILE, unjudgeable } from "../scripts/lib/e2e-timing.mjs";
import { externalTierProblems } from "../scripts/lib/external-tier.mjs";
import { readTree } from "../scripts/lib/git-files.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CWD = "/repo";
const MEASURED_ON = { os: "Linux 1.0", cpu: "Test CPU", cores: 4, node: "v24.0.0", date: "2026-01-02" };
const A = "test/e2e/a.e2e.mjs";
const B = "test/e2e/b.e2e.mjs";

const entry = (/** @type {any} */ total_ms, /** @type {any} */ tolerance_pct = 25) => ({
  total_ms,
  tolerance_pct,
  measured_on: MEASURED_ON,
});
const complete = (file, ms) => ({
  type: "test:complete",
  data: { nesting: 0, name: file, file: resolve(CWD, file), details: { duration_ms: ms } },
});
const stderr = (file, message) => ({ type: "test:stderr", data: { file, message } });
const summary = (ms, success = true) => ({
  type: "test:summary",
  data: { file: undefined, duration_ms: ms, success },
});
const timingOf = (...events) => {
  const timing = createTiming(CWD);
  for (const event of events) timing.take(event);
  return timing.result();
};

// ---- timing ----

test("timing: a file's time is its file-level test:complete, not its tests", () => {
  const nested = complete(A, 7);
  nested.data.nesting = 1;
  const inFile = complete(A, 9);
  inFile.data.name = "a top-level test in the file";
  assert.deepEqual(timingOf(complete(A, 40.4), nested, inFile).files, [{ file: A, ms: 40, launches: 0 }]);
});

test("timing: the total is the run's wall time, not the sum of files", () => {
  const timing = timingOf(complete(A, 10), complete(B, 20), summary(99.6));
  assert.equal(timing.total_ms, 100);
  assert.equal(timing.success, true);
});

test("timing: launch markers are counted per file and hidden", () => {
  const timing = createTiming(CWD);
  assert.equal(timing.take(stderr(A, `${LAUNCH_MARKER}\n`)), true);
  assert.equal(timing.take(stderr(A, `${LAUNCH_MARKER}\n`)), true);
  assert.equal(timing.take(stderr(A, "a real warning\n")), false);
  assert.equal(timing.take(complete(A, 5)), false);
  timing.take(complete(B, 5));
  assert.deepEqual(
    timing.result().files.map((f) => f.launches),
    [2, 0],
  );
});

test("timing: without a run-level summary the total is null", () => {
  const perFile = summary(50);
  perFile.data.file = resolve(CWD, A);
  const timing = timingOf(complete(A, 40), perFile);
  assert.equal(timing.total_ms, null);
  assert.equal(timing.success, null);
  assert.match(formatReport(timing), /total unknown \(no run-level test:summary event\)$/);
});

test("report: at most ten slowest, slowest first, total on the last line", () => {
  const names = Array.from({ length: 12 }, (_, i) => `test/e2e/f${String(i).padStart(2, "0")}.e2e.mjs`);
  const events = names.map((name, i) => complete(name, (i + 1) * 1000));
  const report = formatReport(
    timingOf(...events.toReversed(), stderr(names[0], `${LAUNCH_MARKER}\n`), summary(78_000)),
  );
  const [all, slowest] = report.split("e2e timing: 10 slowest of 12 files\n");
  const listed = (text) => [...text.matchAll(/test\/e2e\/\S+/g)].map(([name]) => name);
  assert.deepEqual(listed(all), names);
  assert.deepEqual(listed(slowest), names.toReversed().slice(0, 10));
  assert.match(all, /1\.0s {2}launches 1 {2}test\/e2e\/f00/);
  assert.equal(report.split("\n").at(-1), "e2e timing: total 78.0s wall (78000 ms), 1 app launches");
});

test("judge: a failed, partial or unfinished run is not judged", () => {
  const files = [complete(A, 1), complete(B, 1)];
  const judge = (...events) => unjudgeable({ ...timingOf(...events), measured_on: MEASURED_ON }, [A, B]);
  assert.equal(judge(...files, summary(5)), null);
  assert.match(judge(...files, summary(5, false)), /e2e run failed; not judged/);
  assert.match(judge(files[0], summary(5)), /partial e2e run \(1 of 2 files, first missing or unexpected: .*b\.e2e/);
  assert.match(judge(...files, complete("test/e2e/c.e2e.mjs", 1), summary(5)), /unexpected: .*c\.e2e/);
  assert.match(judge(...files), /no run-level test:summary event \(Node v24\.0\.0\)/);
});

// ---- budget ----

test("budget: the limit is the budget plus its tolerance", () => {
  assert.equal(limitMs(entry(1000)), 1250);
  assert.equal(limitMs(entry(1000, 0)), 1000);
});

test("budget: a limit that is not a whole millisecond rounds down", () => assert.equal(limitMs(entry(1001)), 1251));

test("budget: actions is chosen only under GITHUB_ACTIONS=true and when recorded", () => {
  const both = { local: entry(1), actions: entry(2) };
  assert.equal(selectEntry(both, { GITHUB_ACTIONS: "true" }), "actions");
  assert.equal(selectEntry(both, {}), "local");
  assert.equal(selectEntry(both, { GITHUB_ACTIONS: "false" }), "local");
  assert.equal(selectEntry({ local: entry(1) }, { GITHUB_ACTIONS: "true" }), "local");
});

test("budget: unknown entry, missing local, missing field and extra field are invalid", () => {
  assert.equal(budgetProblem({ local: entry(1) }), null);
  assert.equal(budgetProblem({ local: entry(1, 0), actions: entry(2) }), null);
  const { tolerance_pct: _dropped, ...noTolerance } = entry(1);
  const { cpu: _cpu, ...noCpu } = MEASURED_ON;
  /** @type {[any, RegExp][]} */
  const invalid = [
    [null, /must be a JSON object/],
    [[], /must be a JSON object/],
    [{ local: entry(1), laptop: entry(1) }, /unknown entry "laptop"/],
    [{ actions: entry(1) }, /missing entry "local"/],
    [{ local: null }, /local: must have exactly/],
    [{ local: noTolerance }, /local: must have exactly/],
    [{ local: { ...entry(1), note: "x" } }, /local: must have exactly/],
    [{ local: { ...entry(1), measured_on: noCpu } }, /local\.measured_on: must have exactly/],
    [{ local: { ...entry(1), measured_on: { ...MEASURED_ON, hostname: "x" } } }, /measured_on: must have exactly/],
    [{ local: { ...entry(1), measured_on: { ...MEASURED_ON, cores: "4" } } }, /cores must be a positive integer/],
    [{ local: { ...entry(1), measured_on: { ...MEASURED_ON, cpu: "" } } }, /cpu must be a non-empty string/],
    [{ local: { ...entry(1), measured_on: { ...MEASURED_ON, node: 24 } } }, /node must be a non-empty string/],
    [{ local: entry(0) }, /total_ms must be a positive integer/],
    [{ local: entry(1.5) }, /total_ms must be a positive integer/],
    [{ local: entry(1, -1) }, /tolerance_pct must be a non-negative integer/],
    [{ local: entry(1, "25") }, /tolerance_pct must be a non-negative integer/],
    [{ local: entry(1), actions: entry(0) }, /actions\.total_ms/],
  ];
  for (const [value, problem] of invalid) assert.match(budgetProblem(value) ?? "valid", problem, JSON.stringify(value));
});

test("ratchet: a raised total_ms or tolerance_pct fails", () => {
  const base = { local: entry(1000) };
  assert.match(
    budgetRegressions(base, { local: entry(1001) })[0],
    /^local\.total_ms: ratchet raised from 1000 to 1001/,
  );
  assert.match(budgetRegressions(base, { local: entry(900, 26) })[0], /^local\.tolerance_pct: ratchet raised/);
});
test("ratchet: a removed entry fails", () =>
  assert.deepEqual(budgetRegressions({ local: entry(1), actions: entry(1) }, { local: entry(1) }), [
    "actions: entry removed; a recorded entry may only shrink",
  ]));
test("ratchet: a lowered number passes", () =>
  assert.deepEqual(budgetRegressions({ local: entry(1000) }, { local: entry(900, 10) }), []));
test("ratchet: adding actions passes, and so does a budget absent at the merge base", () => {
  assert.deepEqual(budgetRegressions({ local: entry(1) }, { local: entry(1), actions: entry(9) }), []);
  assert.deepEqual(budgetRegressions(null, { local: entry(1) }), []);
});

// ---- the scripts end to end, in throwaway repos ----

/** No GIT_* (a git hook's), no GITHUB_ACTIONS (CI's own) and no NODE_TEST_CONTEXT (this runner's), then `extra`. */
function checkEnv(extra = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
  delete env.GITHUB_ACTIONS;
  delete env.NODE_TEST_CONTEXT;
  return { ...env, ...extra };
}
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: checkEnv(), encoding: "utf8", stdio: "pipe" });

let work;
before(() => {
  work = mkdtempSync(join(tmpdir(), "cockpit-e2e-budget-"));
});
after(() => rmSync(work, { recursive: true, force: true }));

function write(dir, path, content) {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), typeof content === "string" ? content : JSON.stringify(content));
}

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
const runScript = (dir, script, extra = {}) =>
  spawnSync(process.execPath, [join(dir, "scripts", script)], { cwd: dir, encoding: "utf8", env: checkEnv(extra) });

/**
 * A repo with two e2e files, a 1000 ms + 25% budget and a finished run of `total_ms`.
 * @param {string} name
 * @param {number | null} total_ms
 * @param {{ budget?: any, timing?: object }} [overrides]
 */
function judged(name, total_ms, { budget = { local: entry(1000) }, timing = {} } = {}) {
  const dir = repo(name, { [A]: "", [B]: "", "test/e2e/helper.mjs": "", [BUDGET_FILE]: budget });
  const files = [A, B].map((file) => ({ file, ms: 1, launches: 1 }));
  write(dir, TIMING_FILE, { total_ms, success: true, measured_on: MEASURED_ON, files, ...timing });
  return dir;
}
const checkBudget = (dir, extra) => runScript(dir, "check-e2e-budget.mjs", extra);

test("check-e2e-budget: exit 1 when the limit is exceeded, the limit itself passes", () => {
  const over = checkBudget(judged("over", 1251));
  assert.equal(over.status, 1, over.stderr);
  assert.match(over.stderr, /e2e time budget exceeded/i);
  assert.match(over.stderr, /local: total 1251 ms > limit 1250 ms \(budget 1000 ms \+ 25%, measured on Test CPU/);
  const at = checkBudget(judged("at-limit", 1250));
  assert.equal(at.status, 0, at.stderr);
});

test("check-e2e-budget: exit 0 when the total shrank", () => {
  const r = checkBudget(judged("shrank", 400));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /e2e time budget \(local\): 400 ms within limit 1250 ms/);
});

test("check-e2e-budget: a missing test:summary exits 2 and names the supported Node version", () => {
  const r = checkBudget(judged("no-summary", null, { timing: { success: null } }));
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /no run-level test:summary event \(Node v24\.0\.0\).*Supported: Node >=22\.12/);
});

test("check-e2e-budget: missing timings, a partial run, a failed run and a malformed budget all exit 2", () => {
  /** @type {Record<string, [string, RegExp]>} */
  const cases = {
    "no-timings": [repo("no-timings", { [A]: "", [BUDGET_FILE]: { local: entry(1) } }), /run pnpm test:e2e first/],
    partial: [judged("partial", 10, { timing: { files: [{ file: A, ms: 1, launches: 0 }] } }), /partial e2e run/],
    failed: [judged("failed", 10, { timing: { success: false } }), /the e2e run failed; not judged/],
    unreadable: [judged("unreadable", 10, { budget: "{not json" }), /cannot read scripts\/e2e-budget\.json/],
    malformed: [judged("malformed", 10, { budget: {} }), /scripts\/e2e-budget\.json: missing entry "local"/],
  };
  for (const [name, [dir, message]] of Object.entries(cases)) {
    const r = checkBudget(dir);
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.match(r.stderr, message, name);
  }
});

test("check-e2e-budget: GITHUB_ACTIONS=true uses the actions entry", () => {
  const dir = judged("actions", 1500, { budget: { local: entry(1000), actions: entry(2000) } });
  assert.equal(checkBudget(dir).status, 1);
  const r = checkBudget(dir, { GITHUB_ACTIONS: "true" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /e2e time budget \(actions\)/);
});

/** A repo whose merge base holds `atBase` (null: no budget there) and whose working tree holds `now`. */
function ratcheted(name, atBase, now) {
  const files = { "test/e2e/axe-allowlist.json": [] };
  const dir = repo(name, atBase === null ? files : { ...files, [BUDGET_FILE]: atBase });
  if (now === null) rmSync(join(dir, BUDGET_FILE), { force: true });
  else write(dir, BUDGET_FILE, now);
  return runScript(dir, "check-ratchets.mjs");
}

test("check-ratchets: a raised e2e budget fails", () => {
  const r = ratcheted("raised", { local: entry(1000) }, { local: entry(2000) });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /scripts\/e2e-budget\.json local\.total_ms: ratchet raised from 1000 to 2000/);
});

test("check-ratchets: a lowered e2e budget passes, and so does the first one", () => {
  const lowered = ratcheted("lowered", { local: entry(1000) }, { local: entry(900) });
  assert.equal(lowered.status, 0, lowered.stderr);
  assert.match(lowered.stdout, /scripts\/e2e-budget\.json OK/);
  const first = ratcheted("first", null, { local: entry(900) });
  assert.equal(first.status, 0, first.stderr);
});

test("check-ratchets: a missing or malformed budget exits 2", () => {
  /** @type {Record<string, [ReturnType<typeof runScript>, RegExp]>} */
  const cases = {
    missing: [ratcheted("missing", { local: entry(1) }, null), /cannot read scripts\/e2e-budget\.json/],
    malformed: [ratcheted("bad-head", { local: entry(1) }, {}), /scripts\/e2e-budget\.json: missing entry "local"/],
    "malformed base": [ratcheted("bad-base", {}, { local: entry(1) }), /at the merge base: missing entry "local"/],
  };
  for (const [name, [r, message]] of Object.entries(cases)) {
    assert.equal(r.status, 2, `${name}: ${r.stderr}`);
    assert.match(r.stderr, message, name);
  }
});

// ---- the reporter, under a real `node --test` ----

function runReporter(name, files, { stale = false } = {}) {
  const dir = repo(name, files);
  if (stale) write(dir, TIMING_FILE, "stale");
  const reporter = `--test-reporter=${join(dir, "scripts", "e2e-timing-reporter.mjs")}`;
  const r = spawnSync(process.execPath, ["--test", reporter, ...Object.keys(files)], {
    cwd: dir,
    encoding: "utf8",
    env: checkEnv(),
  });
  return { r, timing: JSON.parse(readFileSync(join(dir, TIMING_FILE), "utf8")) };
}
const PASSING = 'import { test } from "node:test";\ntest("ok", () => {});\n';

test("reporter: a real node --test run records each file, its launches and the wall total", () => {
  const launching = `${PASSING}for (let i = 0; i < 2; i++) process.stderr.write("${LAUNCH_MARKER}\\n");\n`;
  const { r, timing } = runReporter("reporter", { [A]: launching, [B]: PASSING });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(
    timing.files.map(({ file, launches }) => ({ file, launches })),
    [
      { file: A, launches: 2 },
      { file: B, launches: 0 },
    ],
  );
  for (const { ms } of timing.files) assert.ok(ms > 0);
  assert.ok(timing.total_ms > 0);
  assert.equal(timing.success, true);
  assert.equal(budgetProblem({ local: { ...entry(1), measured_on: timing.measured_on } }), null);
  assert.match(r.stdout, /✔ ok/, "spec's own output is kept");
  assert.ok(!r.stdout.includes(LAUNCH_MARKER));
  assert.match(r.stdout, /e2e timing: total [\d.]+s wall \(\d+ ms\), 2 app launches\n$/);
});

test("reporter: an older run's timing is gone before the first test runs", () => {
  const looks = `import { existsSync } from "node:fs";
import { test } from "node:test";
test("no stale timing", () => { if (existsSync("${TIMING_FILE}")) throw new Error("stale"); });
`;
  const { r } = runReporter("reporter-stale", { [A]: looks }, { stale: true });
  assert.equal(r.status, 0, r.stdout);
});

test("reporter: a failing file is recorded with success false and the run still exits non-zero", () => {
  const failing = 'import { test } from "node:test";\ntest("bad", () => { throw new Error("no"); });\n';
  const { r, timing } = runReporter("reporter-fail", { [A]: failing, [B]: PASSING });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(timing.success, false);
  assert.deepEqual(
    timing.files.map(({ file }) => file),
    [A, B],
  );
});

test("wiring: test:e2e names the reporter and ci-local.sh runs the budget check after it", () => {
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.match(scripts["test:e2e"], /--test-reporter=\.\/scripts\/e2e-timing-reporter\.mjs /);
  const gate = readFileSync(join(ROOT, "scripts", "ci-local.sh"), "utf8");
  assert.match(gate, /^run "e2e: .*pnpm test:e2e\nrun ".*" node scripts\/check-e2e-budget\.mjs$/m);
  const harness = readFileSync(join(ROOT, "test", "e2e", "harness.mjs"), "utf8");
  // The harness spells the marker out: it may not import scripts/ (see the next test).
  assert.match(
    harness,
    new RegExp(`_electron\\.launch\\([\\s\\S]*process\\.stderr\\.write\\("${LAUNCH_MARKER}\\\\n"\\)`),
  );
});

test("wiring: an external test may import the e2e harness", () => {
  const probe = { path: "test/external/probe.external.mjs", text: 'import "../e2e/harness.mjs";\n' };
  const files = [...readTree(["*.mjs", "*.js", "*.cjs"]), probe];
  const { scripts } = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const gateScript = readFileSync(join(ROOT, "scripts", "ci-local.sh"), "utf8");
  assert.deepEqual(externalTierProblems({ files, scripts, gateScript }), []);
});
