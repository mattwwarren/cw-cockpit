// The gate job (.github/workflows/ci.yml) is a thin wrapper around scripts/ci-local.sh. These
// checks read the workflow as text: they cannot show that a live Actions run passes.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const workflow = () => readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
const steps = () =>
  workflow()
    .split(/^ {4}steps:$/m)[1]
    .split(/^ {6}- /m)
    .slice(1);
const gateIndex = (list) => list.findIndex((step) => step.startsWith("run: scripts/ci-local.sh\n"));

// Wall time of the whole gate in cw-cockpit-gate:24.04 held to 2 CPUs and 8 GB, cold installs:
// 26m51.8s on 2026-12-23, on a busy host (1-minute load 46 to 89), so it errs long.
const GATE_2CPU_MS = 1_611_831;
// Checkout, apt and the setup actions: assumed, not measured.
const SETUP_ALLOWANCE_MS = 3 * 60_000;

test("workflow: every action is pinned to a commit SHA with its tag", () => {
  const uses = workflow().match(/uses:.*/g) ?? [];
  assert.ok(uses.length > 0, "expected at least one action");
  for (const line of uses) assert.match(line, /@[0-9a-f]{40} # v/);
});

test("workflow: the job runs the merge gate script", () => {
  assert.ok(gateIndex(steps()) >= 0, "no step runs scripts/ci-local.sh");
});

test("workflow: the Electron download is cached before the gate", () => {
  const list = steps();
  const cache = list.findIndex((step) => /uses: actions\/cache@[0-9a-f]{40} /.test(step));
  assert.ok(cache >= 0, "no actions/cache step");
  assert.ok(cache < gateIndex(list), "the cache step must run before the gate");
  assert.match(list[cache], /^ {10}path: ~\/\.cache\/electron$/m);
  const key = list[cache].match(/^ {10}key: (.+)$/m)?.[1] ?? "";
  for (const part of ["runner.os", "runner.arch", "hashFiles('pnpm-lock.yaml')"])
    assert.ok(key.includes(part), `the cache key is missing ${part}`);
});

test("workflow: the e2e timing is printed after the gate, also when the gate fails", () => {
  const list = steps();
  const print = list.findIndex((step) => step.includes("test-results/e2e-timing.json"));
  assert.ok(print >= 0, "no step prints the timing file");
  assert.ok(print > gateIndex(list), "the print step must run after the gate");
  assert.ok(list[print].includes(`if: \${{ !cancelled() }}`), "the print step must run after a failed gate");
});

// 1.5 times the measured gate plus setup, rounded up to five minutes. A slower gate needs a new
// measurement, not a hand-edited timeout.
test("workflow: the job timeout follows the measured gate time", () => {
  const expected = Math.ceil((1.5 * (GATE_2CPU_MS + SETUP_ALLOWANCE_MS)) / 300_000) * 5;
  assert.equal(Number(workflow().match(/^ {4}timeout-minutes: (\d+)$/m)?.[1]), expected);
});
