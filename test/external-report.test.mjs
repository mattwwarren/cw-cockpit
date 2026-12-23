// The weekly external tier (.github/workflows/external-tier.yml) reports a failed run as one
// GitHub issue. `gh` is always a fake or a stub here: nothing reaches GitHub.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { MARKER, reportExternalTier, TITLE } from "../scripts/lib/external-report.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const RUN_URL = "https://github.example/o/r/actions/runs/42";
const SHA = "0123456789abcdef";

/**
 * A fake `gh`: records each argv; `list` prints `issues` (a string is printed as it is).
 * The list shape, `[{"number": <integer>, "body": <string>}]`, is what `gh` 2.108.0 printed for
 * `issue list --json number,body` against a real repository on 2026-12-23; the values are made up.
 * @param {object[] | string} [issues]
 */
function fakeGh(issues = [], failOn = "") {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[1] === failOn) throw new Error(`gh ${failOn} broke`);
    if (args[1] !== "list") return "";
    return typeof issues === "string" ? issues : JSON.stringify(issues);
  };
  return { calls, gh };
}
const report = (gh, status = "failure") => reportExternalTier({ status, runUrl: RUN_URL, sha: SHA, gh });
const verbs = (calls) => calls.map((args) => args.slice(0, 2).join(" "));
const flag = (args, name) => args[args.indexOf(name) + 1];

test("a failure with no open issue lists, then creates one", () => {
  const { calls, gh } = fakeGh();
  report(gh);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0], ["issue", "list", "--state", "open", "--limit", "1000", "--json", "number,body"]);
  const create = calls[1];
  assert.deepEqual(create.slice(0, 3), ["issue", "create", "--title"]);
  assert.equal(flag(create, "--title"), TITLE);
  const body = flag(create, "--body");
  assert.ok(body.startsWith(MARKER), body);
  assert.ok(body.includes(RUN_URL), body);
  assert.ok(body.includes(SHA), body);
});

test("a failure with an open report issue comments on it", () => {
  const { calls, gh } = fakeGh([{ number: 7, body: `${MARKER}\nearlier` }]);
  report(gh);
  assert.deepEqual(verbs(calls), ["issue list", "issue comment"]);
  assert.equal(calls[1][2], "7");
  const body = flag(calls[1], "--body");
  assert.ok(body.includes(RUN_URL), body);
  assert.ok(body.includes(SHA), body);
});

test("an issue without a leading marker does not match", () => {
  const { calls, gh } = fakeGh([
    { number: 3, body: TITLE },
    { number: 4, body: `quoting ${MARKER} mid-body` },
  ]);
  report(gh);
  assert.deepEqual(verbs(calls), ["issue list", "issue create"]);
});

test("with two report issues the lower number gets the comment", () => {
  const { calls, gh } = fakeGh([
    { number: 12, body: MARKER },
    { number: 9, body: MARKER },
  ]);
  report(gh);
  assert.equal(calls[1][2], "9");
});

test("a passing run never calls gh", () => {
  const { calls, gh } = fakeGh();
  assert.equal(report(gh, "success"), "external tier passed: nothing to report");
  assert.deepEqual(calls, []);
});

test("a list that fails or cannot be read creates and comments nothing", () => {
  /** @type {[issues: object[] | string, failOn: string, message: RegExp][]} */
  const cases = [
    [[], "list", /gh list broke/],
    ["not json", "", /JSON/],
    ['{"number": 1}', "", /not an array/],
  ];
  for (const [issues, failOn, message] of cases) {
    const { calls, gh } = fakeGh(issues, failOn);
    assert.throws(() => report(gh), message);
    assert.deepEqual(verbs(calls), ["issue list"]);
  }
});

test("a failing create or comment propagates", () => {
  assert.throws(() => report(fakeGh([], "create").gh), /gh create broke/);
  assert.throws(() => report(fakeGh([{ number: 1, body: MARKER }], "comment").gh), /gh comment broke/);
});

test("a status that is neither success nor failure is refused before any call", () => {
  for (const status of ["cancelled", ""]) {
    const { calls, gh } = fakeGh();
    assert.throws(() => report(gh, status), /unexpected job status/);
    assert.deepEqual(calls, []);
  }
});

/**
 * Run the real CLI with a PATH holding only a temp directory, so the real `gh` and its token
 * are unreachable. `stub` is the body of the fake `gh`; null means no `gh` at all.
 */
function runCli(t, status, stub) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-report-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, "bin");
  const log = join(dir, "gh.log");
  mkdirSync(bin);
  if (stub !== null) writeFileSync(join(bin, "gh"), `#!/bin/sh\n${stub}\n`, { mode: 0o755 });
  const result = spawnSync(process.execPath, [join(ROOT, "scripts/report-external-tier.mjs")], {
    encoding: "utf8",
    env: {
      PATH: bin,
      GH_LOG: log,
      JOB_STATUS: status,
      GITHUB_SERVER_URL: "https://github.example",
      GITHUB_REPOSITORY: "o/r",
      GITHUB_RUN_ID: "42",
      GITHUB_SHA: SHA,
    },
  });
  let calls = [];
  try {
    calls = readFileSync(log, "utf8").split("\n").filter(Boolean);
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  return { ...result, calls };
}
const LOGGING_GH = 'echo "$1 $2" >>"$GH_LOG"\nif [ "$2" = list ]; then echo "[]"; fi';

test("CLI: a failed job opens the issue", (t) => {
  const r = runCli(t, "failure", LOGGING_GH);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, ["issue list", "issue create"]);
});

test("CLI: the run URL is built from the Actions environment", (t) => {
  const r = runCli(t, "failure", `${LOGGING_GH}\nif [ "$2" = create ]; then echo "$6" >>"$GH_LOG"; fi`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.calls.join("\n").includes(RUN_URL), r.calls.join("\n"));
});

test("CLI: a gh error exits 2, shows gh's stderr and creates nothing", (t) => {
  const r = runCli(t, "failure", 'echo "$1 $2" >>"$GH_LOG"\necho "HTTP 502 from the stub" >&2\nexit 1');
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /HTTP 502 from the stub/);
  assert.deepEqual(r.calls, ["issue list"]);
});

test("CLI: a passed job never calls gh", (t) => {
  const r = runCli(t, "success", LOGGING_GH);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.calls, []);
});

test("CLI: no gh on PATH exits 2", (t) => {
  const r = runCli(t, "failure", null);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /ENOENT/);
});

const workflow = () => readFileSync(join(ROOT, ".github/workflows/external-tier.yml"), "utf8");

test("workflow: every action is pinned to a commit SHA with its tag", () => {
  const uses = workflow().match(/uses:.*/g) ?? [];
  assert.ok(uses.length > 0, "expected at least one action");
  for (const line of uses) assert.match(line, /@[0-9a-f]{40} # v/);
});

test("workflow: scheduled and manual, least privilege, and reports the job status", () => {
  const text = workflow();
  for (const needed of [
    "schedule:",
    "workflow_dispatch:",
    "issues: write",
    "contents: read",
    "pnpm test:external",
    `JOB_STATUS: \${{ job.status }}`,
    `if: \${{ !cancelled() }}`,
    "node scripts/report-external-tier.mjs",
    // One run at a time, so two failures cannot both create the issue.
    "group: external-tier",
    "timeout-minutes: 35",
    "persist-credentials: false",
    `GH_TOKEN: \${{ github.token }}`,
    `GH_REPO: \${{ github.repository }}`,
  ])
    assert.ok(text.includes(needed), `external-tier.yml is missing ${needed}`);
});

// A job timeout cancels the job and skips the report, so every step that can stall must fail on
// its own limit first.
test("workflow: the steps before the report time out before the job does", () => {
  const text = workflow();
  const jobLimit = Number(text.match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]);
  const steps = text
    .split(/^ {4}steps:$/m)[1]
    .split(/^ {6}- /m)
    .slice(1);
  const report = steps.findIndex((step) => step.includes("scripts/report-external-tier.mjs"));
  assert.ok(report > 0, "expected steps before the report step");
  let total = 0;
  for (const step of steps.slice(0, report)) {
    const limit = step.match(/^ {8}timeout-minutes: (\d+)$/m);
    assert.ok(limit, `step has no timeout-minutes: ${step.split("\n")[0]}`);
    total += Number(limit[1]);
  }
  assert.ok(total < jobLimit, `step timeouts add up to ${total}, job timeout is ${jobLimit}`);
});
