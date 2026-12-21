import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  atLeast,
  checkElectron,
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
  if (t === "timeout") return { status: null, stdout: "", missing: false, timedOut: true };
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
    assert.match(r.stdout, /FAIL .*python3 not usable/);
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

test("preflight: a timeout is a warning, not 'not found' (a cold python3/claude on a loaded Mac is slow, not missing)", () => {
  for (const tool of ["tmux", "python3", "claude"]) {
    const f = run({ [tool]: "timeout" });
    assert.equal(by(f, tool)?.level, "warn", tool);
    assert.match(by(f, tool)?.message ?? "", /did not answer .* within 5s/, tool);
    assert.equal(hasFatal(f), false, `${tool} timing out must not block a launch`);
  }
});

test("preflight: tmux exiting non-zero says so instead of claiming it is missing", () => {
  const f = run({ tmux: { status: 1, stdout: "usage: tmux" } });
  assert.equal(by(f, "tmux")?.level, "fatal");
  assert.match(by(f, "tmux")?.message ?? "", /exited with status 1/);
  assert.doesNotMatch(by(f, "tmux")?.message ?? "", /not found/);
});

test("preflight: python3 failing (the macOS stub without the command line tools) points at xcode-select", () => {
  const f = run({ python3: { status: 1, stdout: "xcode-select: note: no developer tools were found" } });
  assert.equal(by(f, "python3")?.level, "fatal");
  assert.match(by(f, "python3")?.message ?? "", /xcode-select/);
});

/**
 * A fake Electron package directory: which files exist and what path.txt says. The env is empty
 * so an ambient ELECTRON_OVERRIDE_DIST_PATH on the machine running the tests cannot redirect the lookup.
 */
const fakeElectronPkg = (files) => ({
  packageDir: "/opt/cw/node_modules/electron",
  env: {},
  exists: (p) => p in files,
  readFile: (p) => files[p] ?? "",
  // no npm: unit tests never spawn the real one
  run: () => ({ status: null, stdout: "", missing: true }),
});

const ELECTRON_DIR = "/opt/cw/node_modules/electron";
const BINARY_ABSENT = { [`${ELECTRON_DIR}/path.txt`]: "electron" };
const BOTH_MISSING_STATES = [{}, BINARY_ABSENT];
const mustNotRun = () => assert.fail("npm must not be probed");
const npmSays =
  (stdout, extra = {}) =>
  () => ({ status: 0, stdout, missing: false, ...extra });

test("electron check: finds the binary the way Electron's installer lays it out, without loading electron", () => {
  const dir = "/opt/cw/node_modules/electron";
  const ok = checkElectron(fakeElectronPkg({ [`${dir}/path.txt`]: "electron\n", [`${dir}/dist/electron`]: "" }));
  assert.equal(ok.level, "ok");
  assert.equal(ok.path, `${dir}/dist/electron`, "the launcher spawns exactly the path that was checked");
  // macOS stores a nested path in path.txt
  const mac = checkElectron(
    fakeElectronPkg({
      [`${dir}/path.txt`]: "Electron.app/Contents/MacOS/Electron",
      [`${dir}/dist/Electron.app/Contents/MacOS/Electron`]: "",
    }),
  );
  assert.equal(mac.level, "ok");
  assert.equal(mac.path, `${dir}/dist/Electron.app/Contents/MacOS/Electron`);
});

test("electron check: a missing binary is fatal and says how to get it, naming the real install script", () => {
  const assertDefaultHint = (message) => {
    assert.match(message, /launch from a terminal downloads it/);
    assert.match(message, /node \/opt\/cw\/node_modules\/electron\/install\.js/);
    assert.doesNotMatch(message, /ignore-scripts/);
  };
  // no path.txt at all: nothing has downloaded it yet, which is every fresh install
  const noPathTxt = checkElectron(fakeElectronPkg({}));
  assert.equal(noPathTxt.level, "fatal");
  assert.match(noPathTxt.message, /never downloaded\. A fresh install has none/);
  assertDefaultHint(noPathTxt.message);
  assert.equal(noPathTxt.path, undefined);
  // path.txt exists but the binary does not
  const noBinary = checkElectron(fakeElectronPkg(BINARY_ABSENT));
  assert.equal(noBinary.level, "fatal");
  assert.match(noBinary.message, /binary missing at \/opt\/cw\/node_modules\/electron\/dist\/electron/);
  assertDefaultHint(noBinary.message);
  // the two leads join the hint differently
  assert.match(noPathTxt.message, /has none; a `cw-cockpit` launch/);
  assert.match(noBinary.message, /dist\/electron\. A `cw-cockpit` launch/);
});

test("electron check: ignore-scripts is mentioned when npm says it is set", () => {
  const calls = [];
  const found = checkElectron({
    ...fakeElectronPkg({}),
    run: (cmd, args) => {
      calls.push([cmd, args]);
      return { status: 0, stdout: "true\n", missing: false };
    },
  });
  assert.ok(
    found.message.endsWith(
      " (ignore-scripts is set in your npm config; it does not stop that download, so set CW_COCKPIT_NO_AUTO_INSTALL=1 if it should)",
    ),
    found.message,
  );
  assert.deepEqual(calls, [["npm", ["config", "get", "ignore-scripts", "--logs-max=0", "--no-update-notifier"]]]);
});

test("electron check: ignore-scripts is not mentioned when npm says false, fails, is absent or is slow", () => {
  const cases = {
    unset: npmSays("false\n"),
    failed: npmSays("true\n", { status: 1 }),
    absent: () => ({ status: null, stdout: "", missing: true }),
    slow: () => ({ status: null, stdout: "", missing: false, timedOut: true }),
  };
  for (const [name, run] of Object.entries(cases)) {
    const found = checkElectron({ ...fakeElectronPkg({}), run });
    assert.doesNotMatch(found.message, /ignore-scripts/, name);
  }
});

test("electron check: an npm warning on stderr does not hide that ignore-scripts is set", () => {
  // captured from npm 11.21.3 with an unknown npm_config_* variable in the environment
  const run = npmSays(
    'npm warn Unknown env config "cockpit-probe". This will stop working in the next major version of npm. See `npm help npmrc` for supported config options.\ntrue\n',
  );
  assert.match(checkElectron({ ...fakeElectronPkg({}), run }).message, /ignore-scripts is set/);
});

test("electron check: the opt-out and override variables change the advice and never probe npm", () => {
  const cases = [
    {
      env: { CW_COCKPIT_NO_AUTO_INSTALL: "1" },
      hint: /CW_COCKPIT_NO_AUTO_INSTALL is set, so a launch will not download it; fetch it with: node \/opt\/cw/,
    },
    {
      env: { ELECTRON_OVERRIDE_DIST_PATH: "/custom/dist" },
      hint: /ELECTRON_OVERRIDE_DIST_PATH is set, so nothing is downloaded: put the binary there, or unset it/,
    },
  ];
  for (const { env, hint } of cases) {
    const found = checkElectron({ ...fakeElectronPkg({}), env, run: mustNotRun });
    assert.match(found.message, hint);
    assert.doesNotMatch(found.message, /downloads it/);
  }
});

test("electron check: after a tried download only the manual command is offered", () => {
  const expected = [
    `Electron's binary was never downloaded. A fresh install has none; fetch it with: node ${ELECTRON_DIR}/install.js`,
    `Electron binary missing at ${ELECTRON_DIR}/dist/electron. Fetch it with: node ${ELECTRON_DIR}/install.js`,
  ];
  for (const [i, files] of BOTH_MISSING_STATES.entries()) {
    const found = checkElectron({ ...fakeElectronPkg(files), downloadTried: true, run: mustNotRun });
    assert.equal(found.message, expected[i]);
  }
});

test("electron check: a present binary never spawns npm", () => {
  const files = { ...BINARY_ABSENT, [`${ELECTRON_DIR}/dist/electron`]: "" };
  assert.equal(checkElectron({ ...fakeElectronPkg(files), run: mustNotRun }).level, "ok");
});

test("the electron package has no install script, so a fresh install has no binary", () => {
  // README "Install" relies on this; if Electron brings a script back, revisit that text
  const manifest = createRequire(import.meta.url).resolve("electron/package.json");
  assert.equal(JSON.parse(readFileSync(manifest, "utf8")).scripts, undefined);
});

test("electron check: ELECTRON_OVERRIDE_DIST_PATH is honoured, as Electron's own lookup does", () => {
  const found = checkElectron({
    ...fakeElectronPkg({ "/custom/dist/electron": "" }),
    env: { ELECTRON_OVERRIDE_DIST_PATH: "/custom/dist" },
  });
  assert.equal(found.level, "ok");
  assert.equal(found.path, "/custom/dist/electron");
  const missing = checkElectron({ ...fakeElectronPkg({}), env: { ELECTRON_OVERRIDE_DIST_PATH: "/custom/dist" } });
  assert.equal(missing.level, "fatal");
});

test("cli: --check always reports Electron (ok where it is installed, FAIL where it is not, e.g. CI)", () => {
  // A fresh install has no Electron binary, so it may legitimately be absent. This pins that
  // Electron is CHECKED and reported, not that it is present.
  const r = cli(["--check"], process.env);
  assert.match(r.stdout, /^(ok|FAIL) +[Ee]lectron/m);
});

test("cli: a missing Electron binary fails --check fast with a fix and no download attempt", () => {
  const env = { ...process.env, ELECTRON_OVERRIDE_DIST_PATH: join(tmpdir(), "cockpit-no-such-electron-dist") };
  const started = Date.now();
  const r = cli(["--check"], env);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /FAIL +Electron binary missing at/);
  assert.match(r.stdout, /ELECTRON_OVERRIDE_DIST_PATH is set/);
  assert.doesNotMatch(r.stdout + r.stderr, /Downloading Electron/, "a check must not start a download");
  assert.ok(Date.now() - started < 5000, "reporting a missing binary must not wait on the network");
});
