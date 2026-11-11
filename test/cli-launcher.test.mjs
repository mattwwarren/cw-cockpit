// The launcher flags through the real CLI, with HOME pointed at a temp directory. The macOS
// install itself cannot run here (it needs Electron.app and plutil), so these cover the wiring:
// flag order, exit codes, and that uninstall needs neither Electron nor a login shell.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { desktopFilePath } from "../launcher-install.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const BIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "cw-cockpit.mjs");
const temp = useTempDir();
const linuxOnly = { skip: process.platform === "linux" ? false : "the .desktop paths are Linux-only" };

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

test("--uninstall-launcher removes the launcher --install-launcher wrote", linuxOnly, () => {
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
