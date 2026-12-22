import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { describeInstallResult, INSTALL_TIMEOUT_MS, OPT_OUT_ENV, repairElectron } from "../electron-repair.mjs";
import { checkElectron } from "../preflight.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const DIR = "/opt/cw/node_modules/electron";

/**
 * A fake Electron package directory: which files exist and what path.txt says. The env is empty
 * so an ambient ELECTRON_OVERRIDE_DIST_PATH on the machine running the tests cannot redirect it.
 */
const fakePkg = (files, env = {}) => ({
  packageDir: DIR,
  env,
  exists: (p) => p in files,
  readFile: (p) => files[p] ?? "",
  // no npm: unit tests never spawn the real one
  run: () => ({ status: null, stdout: "", missing: true }),
});
const INSTALLED = { [`${DIR}/path.txt`]: "electron", [`${DIR}/dist/electron`]: "" };
const OK_RUN = { status: 0, signal: null };
const never = () => assert.fail("the installer must not run");

test("repair: a skipped download runs Electron's installer once, then re-checks", () => {
  const missing = checkElectron(fakePkg({}));
  assert.equal(missing.installScript, `${DIR}/install.js`);
  const ran = [];
  const fixed = repairElectron(missing, {
    interactive: true,
    env: {},
    run: (script) => {
      ran.push(script);
      return OK_RUN;
    },
    recheck: () => checkElectron(fakePkg(INSTALLED)),
  });
  assert.deepEqual(ran, [`${DIR}/install.js`]);
  assert.equal(fixed.level, "ok");
  assert.equal(fixed.path, `${DIR}/dist/electron`);
});

test("repair: a working Electron is returned untouched and the installer never runs", () => {
  const ok = checkElectron(fakePkg(INSTALLED));
  assert.equal(repairElectron(ok, { interactive: true, env: {}, run: never, recheck: never }), ok);
});

test("repair: a failed download stays fatal, says why, and points at proxy/mirror and the opt-out", () => {
  const missing = checkElectron(fakePkg({}));
  assert.match(missing.message, /launch from a terminal downloads it/);
  const still = repairElectron(missing, {
    interactive: true,
    env: {},
    run: () => ({ status: 1, signal: null }),
    recheck: (opts) => checkElectron({ ...fakePkg({}), ...opts }),
  });
  assert.equal(still.level, "fatal");
  assert.equal(still.path, undefined);
  assert.match(still.message, /exited with status 1/);
  assert.match(still.message, /ELECTRON_MIRROR/);
  assert.match(still.message, new RegExp(`${OPT_OUT_ENV}=1`));
  assert.doesNotMatch(still.message, /launch from a terminal downloads it/);
  assert.ok(
    still.message.startsWith(
      `Electron's binary was never downloaded. A fresh install has none; fetch it with: node ${DIR}/install.js\n`,
    ),
    still.message,
  );
  assert.doesNotMatch(still.message, /ignore-scripts/);
});

test("repair: an installer that exits 0 but leaves no binary is reported as exactly that", () => {
  const missing = checkElectron(fakePkg({}));
  const still = repairElectron(missing, { interactive: true, env: {}, run: () => OK_RUN, recheck: () => missing });
  assert.match(still.message, /finished but left no binary/);
});

test("repair: a killed, timed-out or unstartable installer never prints 'status null'", () => {
  assert.match(describeInstallResult({ status: null, signal: "SIGKILL" }), /killed by SIGKILL/);
  const timedOut = Object.assign(new Error("spawnSync node ETIMEDOUT"), { code: "ETIMEDOUT" });
  assert.match(
    describeInstallResult({ status: null, signal: "SIGKILL", error: timedOut }),
    new RegExp(`timed out after ${INSTALL_TIMEOUT_MS / 60000} minutes`),
  );
  const noStart = Object.assign(new Error("spawn node ENOENT"), { code: "ENOENT" });
  assert.match(
    describeInstallResult({ status: null, signal: null, error: noStart }),
    /could not start: spawn node ENOENT/,
  );
  for (const r of [
    { status: null, signal: "SIGKILL" },
    { status: null, signal: null, error: noStart },
  ]) {
    assert.doesNotMatch(describeInstallResult(r), /status null/);
  }
});

test("repair: with an override dir it does not download (that would not fix the lookup)", () => {
  const missing = checkElectron(fakePkg({}, { ELECTRON_OVERRIDE_DIST_PATH: "/custom/dist" }));
  assert.equal(missing.installScript, undefined);
  assert.equal(repairElectron(missing, { interactive: true, env: {}, run: never, recheck: never }), missing);
});

test("repair: the opt-out variable keeps a managed machine's no-install-scripts policy", () => {
  const missing = checkElectron(fakePkg({}));
  const env = { [OPT_OUT_ENV]: "1" };
  assert.equal(repairElectron(missing, { interactive: true, env, run: never, recheck: never }), missing);
});

test("repair: with nobody watching (no terminal) it does not start a silent download", () => {
  const missing = checkElectron(fakePkg({}));
  assert.equal(repairElectron(missing, { interactive: false, env: {}, run: never, recheck: never }), missing);
});

// --- the wiring in bin/cw-cockpit.mjs, end to end -------------------------------------------------
//
// A copy of just the launcher's modules beside a stub `electron` package whose install.js drops a
// sentinel file and lays out a binary that exits 0. The real package resolves `electron` from its
// own location, so only a copy can be pointed at a stub. Python's pty module gives the child a real
// terminal, because the repair only runs where someone can see it.

const PTY = "import os,pty,sys\nsys.exit(os.waitstatus_to_exitcode(pty.spawn(sys.argv[1:])))";
const STUB_INSTALL = `
const fs = require("node:fs");
const path = require("node:path");
fs.writeFileSync(path.join(__dirname, "installed.sentinel"), "ran");
fs.mkdirSync(path.join(__dirname, "dist"), { recursive: true });
fs.writeFileSync(path.join(__dirname, "path.txt"), "electron");
const bin = path.join(__dirname, "dist", "electron");
fs.writeFileSync(bin, "#!/bin/sh\\nexit 0\\n");
fs.chmodSync(bin, 0o755);
`;

/** Builds the stub layout, runs `body(dir, run)` and removes it again. */
function withFakeCockpit(body) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-repair-"));
  try {
    mkdirSync(join(dir, "bin"));
    for (const f of ["electron-repair.mjs", "launcher-install.mjs", "preflight.mjs", "shell-env.mjs", "package.json"]) {
      copyFileSync(join(ROOT, f), join(dir, f));
    }
    copyFileSync(join(ROOT, "bin", "cw-cockpit.mjs"), join(dir, "bin", "cw-cockpit.mjs"));
    const pkg = join(dir, "node_modules", "electron");
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "electron", version: "0.0.0" }));
    writeFileSync(join(pkg, "install.js"), STUB_INSTALL);
    chmodSync(join(pkg, "install.js"), 0o644);
    const sentinel = join(pkg, "installed.sentinel");
    const run = (args, { tty, env = {} }) => {
      const cmd = [process.execPath, join(dir, "bin", "cw-cockpit.mjs"), ...args];
      // an ambient override or opt-out on the machine running the tests must not decide the result
      const clean = { ...process.env };
      delete clean.ELECTRON_OVERRIDE_DIST_PATH;
      delete clean[OPT_OUT_ENV];
      // nor may the developer's .npmrc decide whether ignore-scripts is mentioned
      delete clean.NPM_CONFIG_IGNORE_SCRIPTS;
      clean.npm_config_ignore_scripts = "false";
      // a relative SHELL makes applyLoginPath skip the login shell, so the host's dotfiles (a slow
      // nvm, an auto-attaching tmux) cannot slow the run or change PATH on a Mac
      clean.SHELL = "sh";
      Object.assign(clean, env);
      const [file, argv] = tty ? ["python3", ["-I", "-c", PTY, ...cmd]] : [cmd[0], cmd.slice(1)];
      const r = spawnSync(file, argv, { encoding: "utf8", env: clean, timeout: 60000 });
      return { status: r.status, out: `${r.stdout}${r.stderr}` };
    };
    body(run, () => existsSync(sentinel));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("cli: a launch with a terminal repairs a missing Electron by running its installer", () => {
  withFakeCockpit((run, installed) => {
    const r = run([], { tty: true });
    assert.ok(installed(), `the installer should have run:\n${r.out}`);
    assert.match(r.out, /downloading it now/);
    // the repaired finding is the one that gets launched: the launch did not fall through to the
    // fatal "binary never downloaded" report (independent of whether the host has tmux)
    assert.doesNotMatch(r.out, /FAIL +Electron/);
  });
});

test("cli: --check on the same machine reports the missing binary and never runs the installer", () => {
  withFakeCockpit((run, installed) => {
    const r = run(["--check"], { tty: true });
    assert.equal(r.status, 1);
    assert.match(r.out, /FAIL +Electron's binary was never downloaded/);
    assert.doesNotMatch(r.out, /ignore-scripts/);
    assert.equal(installed(), false, "a check must stay read-only and offline");
  });
});

test("cli: --check asks the real npm, and says when ignore-scripts is set", () => {
  withFakeCockpit((run, installed) => {
    const r = run(["--check"], { tty: false, env: { npm_config_ignore_scripts: "true" } });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /ignore-scripts is set/);
    assert.equal(installed(), false);
  });
});

test("cli: a launch with no terminal (the Linux menu entry) leaves the fatal finding and downloads nothing", () => {
  withFakeCockpit((run, installed) => {
    const r = run([], { tty: false });
    assert.equal(r.status, 1);
    assert.match(r.out, /FAIL +Electron's binary was never downloaded/);
    assert.equal(installed(), false);
  });
});

test("cli: the opt-out variable and an override dir each stop a launch from downloading", () => {
  withFakeCockpit((run, installed) => {
    // each run must reach the repair gate and refuse (exit 1 with the Electron finding), so a
    // harness failure that dies earlier cannot pass as "nothing downloaded"
    const optOut = run([], { tty: true, env: { [OPT_OUT_ENV]: "1" } });
    assert.equal(optOut.status, 1, optOut.out);
    assert.match(optOut.out, /FAIL +Electron's binary was never downloaded/);
    assert.doesNotMatch(optOut.out, /downloading it now/);
    assert.match(optOut.out, /CW_COCKPIT_NO_AUTO_INSTALL is set/);
    assert.equal(installed(), false, "opt-out");
    const override = run([], {
      tty: true,
      env: { ELECTRON_OVERRIDE_DIST_PATH: join(tmpdir(), "cockpit-no-such-dist") },
    });
    assert.equal(override.status, 1, override.out);
    assert.match(override.out, /FAIL +Electron binary missing at/);
    assert.doesNotMatch(override.out, /downloading it now/);
    assert.equal(installed(), false, "override dir");
  });
});
