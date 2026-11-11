// A package root and a fake Electron.app for the launcher installer tests. The fake only carries
// what the installer's OWN logic touches (a binary, a plist, an icon, a symlink); Electron's real
// layout is checked against test/fixtures/electron-darwin-Info.plist, never against this.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";

/** Call once per test file: one temp directory for every case in it. */
export function useTempDir() {
  /** @type {{ dir: string, n: number }} */
  const state = { dir: "", n: 0 };
  before(() => {
    state.dir = mkdtempSync(join(tmpdir(), "cw-cockpit-install-"));
  });
  after(() => rmSync(state.dir, { recursive: true, force: true }));
  return {
    /** A fresh, empty directory. */
    fresh: () => {
      const d = join(state.dir, `case-${state.n++}`);
      mkdirSync(d, { recursive: true });
      return d;
    },
  };
}

/**
 * @param {string} base  An empty directory.
 * @param {{ failOn?: string, status?: number | null }} [opts]  Make this command fail (default exit 1).
 */
export function launcherFixture(base, { failOn, status = 1 } = {}) {
  const root = join(base, "pkg");
  mkdirSync(join(root, "assets"), { recursive: true });
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "cw-cockpit", version: "9.8.7" }));
  writeFileSync(join(root, "assets", "icon.icns"), "OUR-ICON");
  writeFileSync(join(root, "assets", "icon.png"), "PNG");
  const app = join(base, "electron", "Electron.app");
  mkdirSync(join(app, "Contents", "MacOS"), { recursive: true });
  mkdirSync(join(app, "Contents", "Resources"), { recursive: true });
  mkdirSync(join(app, "Contents", "Frameworks", "F.framework", "Versions", "A"), { recursive: true });
  writeFileSync(join(app, "Contents", "MacOS", "Electron"), "#!binary");
  writeFileSync(join(app, "Contents", "Info.plist"), "<plist/>");
  writeFileSync(join(app, "Contents", "Resources", "electron.icns"), "ELECTRON-ICON");
  symlinkSync("A", join(app, "Contents", "Frameworks", "F.framework", "Versions", "Current"));
  const home = join(base, "home");
  mkdirSync(home);
  /** @type {{ command: string, args: string[] }[]} */
  const calls = [];
  const run = (/** @type {string} */ command, /** @type {string[]} */ args) => {
    calls.push({ command, args });
    return command === failOn ? { status, stdout: status === null ? "" : "boom" } : { status: 0, stdout: "" };
  };
  return { root, home, calls, run, electronExe: join(app, "Contents", "MacOS", "Electron") };
}
