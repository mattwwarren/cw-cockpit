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

// SAFE_PATH is the only defence against .desktop and shell injection through the install path.
const UNSAFE = [" ", "'", '"', "$", "`", "%", ";", "&", "|", "\\", "\n", "(", ")", "*", "?", "#", "<", ">", "!"];

for (const ch of UNSAFE) {
  test(`Linux: a path containing ${JSON.stringify(ch)} is refused and nothing is written`, () => {
    for (const where of ["node", "root"]) {
      const f = fixture();
      const bad = `/opt/a${ch}b`;
      const opts = where === "node" ? { nodeExe: `${bad}/node` } : { root: `${bad}/pkg` };
      assert.throws(
        () => installLauncher({ ...f, platform: "linux", nodeExe: "/usr/bin/node", ...opts }),
        /cannot write a launcher/,
      );
      assert.equal(existsSync(desktopFilePath(f.home)), false);
    }
  });
}

test("uninstall: removes the Linux .desktop entry it wrote, then reports nothing to do", () => {
  const f = fixture();
  const { path } = linux(f);
  assert.deepEqual(uninstallLauncher({ platform: "linux", home: f.home }), { path, removed: true });
  assert.equal(existsSync(path), false);
  assert.deepEqual(uninstallLauncher({ platform: "linux", home: f.home }), { path, removed: false });
});
