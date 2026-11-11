import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { desktopFilePath, installLauncher, uninstallLauncher } from "../launcher-install.mjs";
import { launcherFixture, useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();
const fixture = () => launcherFixture(temp.fresh());
const linux = (/** @type {ReturnType<typeof launcherFixture>} */ f, nodeExe = "/usr/bin/node") =>
  installLauncher({ ...f, platform: "linux", nodeExe });

test("Linux: writes a .desktop entry that starts the CLI through a login shell, with the icon", () => {
  const f = fixture();
  const { path } = linux(f);
  assert.equal(path, desktopFilePath(f.home));
  const text = readFileSync(path, "utf8");
  assert.match(text, /^\[Desktop Entry\]$/m);
  // Double quotes: the Desktop Entry spec's quoting. Single quotes are not special to it.
  assert.ok(text.includes(`Exec=/bin/sh -lc "exec /usr/bin/node ${join(f.root, "bin", "cw-cockpit.mjs")}"`));
  assert.ok(text.includes(`Icon=${join(f.root, "assets", "icon.png")}`));
  assert.match(text, /^Terminal=false$/m);
  assert.match(text, /^X-CW-Cockpit-Launcher=true$/m);
});

test("Linux: running it again replaces the file it wrote", () => {
  const f = fixture();
  const { path } = linux(f);
  writeFileSync(path, readFileSync(path, "utf8").replace("Name=CW Cockpit", "Name=Old"));
  linux(f);
  assert.match(readFileSync(path, "utf8"), /^Name=CW Cockpit$/m);
});

test("Linux: a .desktop file it did not write is never overwritten or deleted", () => {
  const f = fixture();
  const dest = desktopFilePath(f.home);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, "[Desktop Entry]\nName=Mine\nExec=custom --flags\n");
  assert.throws(() => linux(f), /not made by cw-cockpit/);
  assert.throws(() => uninstallLauncher({ platform: "linux", home: f.home }), /not made by cw-cockpit/);
  assert.match(readFileSync(dest, "utf8"), /Exec=custom --flags/);
});

test("Linux: a file that only mentions the marker in another key is not ours", () => {
  const f = fixture();
  const dest = desktopFilePath(f.home);
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, "[Desktop Entry]\nName=Mine\nComment=X-CW-Cockpit-Launcher=true\n");
  assert.throws(() => linux(f), /not made by cw-cockpit/);
  assert.throws(() => uninstallLauncher({ platform: "linux", home: f.home }), /not made by cw-cockpit/);
});

// The allowlist is the only defence against .desktop and shell injection through the install
// path, so every printable ASCII character, a tab and a non-ASCII one are tried, and the refused
// set is exactly the complement of the allowed class.
const ALLOWED = /[A-Za-z0-9_@+=:,./-]/;
const TRIED = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), "\t", "\n", "\u00e9"];

test("Linux: exactly the characters outside the allowed class are refused, in the node path and the package path", () => {
  for (const ch of TRIED) {
    for (const where of ["node", "root"]) {
      const f = fixture();
      const bad = `/opt/a${ch}b`;
      const opts = where === "node" ? { nodeExe: `${bad}/node` } : { root: `${bad}/pkg` };
      const attempt = () => installLauncher({ ...f, platform: "linux", nodeExe: "/usr/bin/node", ...opts });
      if (ALLOWED.test(ch)) {
        // Safe characters pass the allowlist (the icon file need not exist for the entry to be written).
        assert.doesNotThrow(attempt, `${JSON.stringify(ch)} in the ${where} path should be allowed`);
      } else {
        assert.throws(attempt, /cannot write a launcher/, `${JSON.stringify(ch)} in the ${where} path must be refused`);
        assert.equal(existsSync(desktopFilePath(f.home)), false);
      }
    }
  }
});

test("uninstall: removes the Linux .desktop entry it wrote, then reports nothing to do", () => {
  const f = fixture();
  const { path } = linux(f);
  assert.deepEqual(uninstallLauncher({ platform: "linux", home: f.home }), { path, removed: true });
  assert.equal(existsSync(path), false);
  assert.deepEqual(uninstallLauncher({ platform: "linux", home: f.home }), { path, removed: false });
});
