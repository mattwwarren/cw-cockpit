// The launcher flags through the real CLI, with HOME pointed at a temp directory. The macOS
// install itself cannot run here (it needs Electron.app and plutil), so these cover the wiring:
// exit codes and messages, and (on macOS only, where the login shell exists) that --help,
// --version and the launcher flags never start the user's login shell.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { desktopFilePath } from "../launcher-install.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "cw-cockpit.mjs");
const temp = useTempDir();
const SAFE = /^[A-Za-z0-9_@+=:,./-]+$/;
const linuxOnly = { skip: process.platform === "linux" ? false : "the .desktop paths are Linux-only" };
const installable = {
  skip:
    process.platform !== "linux"
      ? "the .desktop paths are Linux-only"
      : [BIN, process.execPath].every((p) => SAFE.test(p))
        ? false
        : "this checkout or node path has characters a .desktop launcher refuses",
};

/** @param {string[]} args @param {string} home */
const cli = (args, home) =>
  spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    env: { ...process.env, HOME: home },
    timeout: 30000,
  });

test("--help lists the launcher flags", () => {
  const r = cli(["--help"], temp.fresh());
  assert.equal(r.status, 0);
  assert.match(r.stdout, /--install-launcher/);
  assert.match(r.stdout, /--uninstall-launcher/);
});

test("--uninstall-launcher with nothing installed exits 0 and says so", () => {
  const r = cli(["--uninstall-launcher"], temp.fresh());
  assert.equal(r.status, 0);
  assert.match(r.stdout, /nothing to remove at/);
});

test("--uninstall-launcher removes the launcher --install-launcher wrote", installable, () => {
  const home = temp.fresh();
  const installed = cli(["--install-launcher"], home);
  assert.equal(installed.status, 0, installed.stderr);
  assert.ok(existsSync(desktopFilePath(home)));
  assert.match(readFileSync(desktopFilePath(home), "utf8"), /X-CW-Cockpit-Launcher=true/);
  const removed = cli(["--uninstall-launcher"], home);
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /removed /);
  assert.equal(existsSync(desktopFilePath(home)), false);
});

test("--uninstall-launcher refuses a .desktop file it did not write, with exit 1", linuxOnly, () => {
  const home = temp.fresh();
  mkdirSync(dirname(desktopFilePath(home)), { recursive: true });
  writeFileSync(desktopFilePath(home), "[Desktop Entry]\nName=Mine\n");
  const r = cli(["--uninstall-launcher"], home);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not made by cw-cockpit/);
  assert.ok(existsSync(desktopFilePath(home)));
});

// If applyLoginPath() ran before these flags it would start $SHELL (an interactive login shell, so
// the user's rc files) on a Mac. A fake shell that leaves a sentinel shows whether it did. The
// child's output is piped, which is the "not a terminal" case that does start a login shell.
const macOnly = { skip: process.platform === "darwin" ? false : "the login shell is only started on macOS" };

for (const args of [["--help"], ["--version"], ["--uninstall-launcher"]]) {
  test(`${args[0]} does not start the login shell`, macOnly, () => {
    const home = temp.fresh();
    const sentinel = join(home, "shell-ran");
    const fake = join(home, "fake-shell");
    writeFileSync(fake, `#!/bin/sh\ntouch ${sentinel}\n`);
    chmodSync(fake, 0o755);
    const r = spawnSync(process.execPath, [BIN, ...args], {
      encoding: "utf8",
      env: { ...process.env, HOME: home, SHELL: fake },
      timeout: 30000,
    });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(existsSync(sentinel), false);
  });
}
