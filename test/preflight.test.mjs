import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  atLeast,
  checkEnvironment,
  formatFindings,
  hasFatal,
  installHint,
  parsePythonVersion,
  parseTmuxVersion,
} from "../preflight.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

test("tmux version parsing: release, letter suffix, next-, and unparseable", () => {
  assert.deepEqual(parseTmuxVersion("tmux 3.4"), { major: 3, minor: 4 });
  assert.deepEqual(parseTmuxVersion("tmux 3.3a"), { major: 3, minor: 3 });
  assert.deepEqual(parseTmuxVersion("tmux next-3.5"), { major: 3, minor: 5 });
  assert.deepEqual(parseTmuxVersion("tmux 2.9a\n"), { major: 2, minor: 9 });
  assert.equal(parseTmuxVersion("tmux master"), null);
  assert.equal(parseTmuxVersion(""), null);
});

test("python version parsing", () => {
  assert.deepEqual(parsePythonVersion("Python 3.9.25"), { major: 3, minor: 9 });
  assert.deepEqual(parsePythonVersion("Python 3.13.15\n"), { major: 3, minor: 13 });
  assert.equal(parsePythonVersion("not python"), null);
});

test("atLeast compares major then minor, not lexically (3.10 is newer than 3.9)", () => {
  assert.equal(atLeast({ major: 3, minor: 10 }, { major: 3, minor: 9 }), true);
  assert.equal(atLeast({ major: 3, minor: 2 }, { major: 3, minor: 2 }), true);
  assert.equal(atLeast({ major: 3, minor: 1 }, { major: 3, minor: 2 }), false);
  assert.equal(atLeast({ major: 4, minor: 0 }, { major: 3, minor: 9 }), true);
  assert.equal(atLeast({ major: 2, minor: 9 }, { major: 3, minor: 2 }), false);
});

/** Fake tools: name -> {status, stdout} or "missing". */
const fakeRun = (tools) => (cmd) => {
  const t = tools[cmd];
  if (t === undefined || t === "missing") return { status: null, stdout: "", missing: true };
  return { status: t.status ?? 0, stdout: t.stdout, missing: false };
};
const GOOD = {
  tmux: { stdout: "tmux 3.4" },
  python3: { stdout: "Python 3.9.25" },
  claude: { stdout: "2.1.318 (Claude Code)" },
};
const run = (tools, platform = "darwin") => checkEnvironment({ run: fakeRun({ ...GOOD, ...tools }), platform });
const by = (findings, tool) => findings.find((f) => f.tool === tool);

test("preflight: everything present is clean, including the macOS system python 3.9", () => {
  const f = run({});
  assert.equal(hasFatal(f), false);
  assert.deepEqual(formatFindings(f), [], "nothing to report when all is well");
  assert.equal(formatFindings(f, { all: true }).length, 3);
});

test("preflight: missing or too-old tmux is fatal, with a Mac-aware hint", () => {
  const missing = run({ tmux: "missing" });
  assert.equal(by(missing, "tmux")?.level, "fatal");
  assert.match(by(missing, "tmux")?.message ?? "", /brew install tmux/);
  assert.match(by(run({ tmux: "missing" }, "linux"), "tmux")?.message ?? "", /apt install tmux/);

  const old = run({ tmux: { stdout: "tmux 3.1c" } });
  assert.equal(by(old, "tmux")?.level, "fatal");
  assert.match(by(old, "tmux")?.message ?? "", /3\.1 is too old \(need 3\.2\+\)/);

  assert.equal(by(run({ tmux: { stdout: "tmux 3.2" } }), "tmux")?.level, "ok");
  assert.equal(by(run({ tmux: { stdout: "tmux 3.10" } }), "tmux")?.level, "ok", "3.10 > 3.2");
});

test("preflight: an unreadable tmux version warns instead of blocking", () => {
  const f = run({ tmux: { stdout: "tmux master" } });
  assert.equal(by(f, "tmux")?.level, "warn");
  assert.equal(hasFatal(f), false);
});

test("preflight: python3 missing or older than 3.9 is fatal", () => {
  assert.equal(by(run({ python3: "missing" }), "python3")?.level, "fatal");
  const old = run({ python3: { stdout: "Python 3.8.18" } });
  assert.equal(by(old, "python3")?.level, "fatal");
  assert.match(by(old, "python3")?.message ?? "", /3\.8 is too old \(need 3\.9\+\)/);
});

test("preflight: claude missing is only a warning (presets show 'not installed')", () => {
  const f = run({ claude: "missing" });
  assert.equal(by(f, "claude")?.level, "warn");
  assert.equal(hasFatal(f), false);
  assert.equal(formatFindings(f).length, 1);
});

test("a command that exits non-zero counts as missing", () => {
  assert.equal(by(run({ tmux: { status: 1, stdout: "usage: tmux" } }), "tmux")?.level, "fatal");
});

test("installHint differs by platform", () => {
  assert.match(installHint("tmux", "darwin"), /brew/);
  assert.doesNotMatch(installHint("tmux", "linux"), /brew/);
  assert.match(installHint("python3", "darwin"), /xcode-select/);
});

// ---- the real CLI ----

const cli = (args, env) =>
  spawnSync(process.execPath, [join(ROOT, "bin", "cw-cockpit.mjs"), ...args], { encoding: "utf8", env });

test("cli: --version prints the package version; --help prints usage", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const v = cli(["--version"], process.env);
  assert.equal(v.status, 0);
  assert.equal(v.stdout.trim(), pkg.version);
  const h = cli(["--help"], process.env);
  assert.equal(h.status, 0);
  assert.match(h.stdout, /Usage:/);
  assert.match(h.stdout, /tmux 3\.2\+/);
});

test("cli: --check fails with an actionable message when tmux and python3 are not on PATH", () => {
  const empty = mkdtempSync(join(tmpdir(), "cockpit-nopath-"));
  try {
    const r = cli(["--check"], { PATH: empty });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /FAIL .*tmux not found/);
    assert.match(r.stdout, /FAIL .*python3 not found/);
    assert.match(r.stdout, /warn .*claude not found/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("cli: launching without tmux refuses before opening any window", () => {
  const empty = mkdtempSync(join(tmpdir(), "cockpit-nopath2-"));
  try {
    const r = cli([], { PATH: empty });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /tmux not found/);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("pty_bridge.py stays importable on Python 3.9 (macOS system python): annotations must be lazy", () => {
  // `list[str] | None` in a signature raises TypeError at import on 3.9 unless annotations are
  // postponed. Verified in a python:3.9 container; this pins the line that makes it work.
  assert.match(readFileSync(join(ROOT, "pty_bridge.py"), "utf8"), /^from __future__ import annotations$/m);
});
