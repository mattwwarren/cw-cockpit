import assert from "node:assert/strict";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Script } from "node:vm";
import { appBundleOf, installLauncher, launchScript, uninstallLauncher } from "../launcher-install.mjs";

/** @type {string} */
let tmp;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cw-cockpit-install-"));
});
after(() => rmSync(tmp, { recursive: true, force: true }));

let n = 0;
/** A package root and a fake Electron.app, in their own directory. */
function fixture() {
  const base = join(tmp, `case-${n++}`);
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
    return { status: 0, stdout: "" };
  };
  return { root, home, calls, run, electronExe: join(app, "Contents", "MacOS", "Electron") };
}

test("appBundleOf: the .app that contains the binary, or null", () => {
  assert.equal(appBundleOf("/x/dist/Electron.app/Contents/MacOS/Electron"), "/x/dist/Electron.app");
  assert.equal(appBundleOf("/x/dist/electron"), null);
});

test("launchScript: valid JavaScript that loads the cockpit from the given package", () => {
  const src = launchScript('/opt/my "pkg"');
  assert.doesNotThrow(() => new Script(src));
  assert.ok(src.includes(JSON.stringify('/opt/my "pkg"')));
  assert.match(src, /applyLoginPath\(\{ force: true \}\)/);
  assert.match(src, /load\("main\.mjs"\)/);
});

test("macOS: builds the app from a copy of Electron.app with our icon, names, stub and ad-hoc signature", () => {
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "darwin" });
  assert.equal(path, join(f.home, "Applications", "CW Cockpit.app"));
  const resources = join(path, "Contents", "Resources");
  assert.equal(readFileSync(join(resources, "electron.icns"), "utf8"), "OUR-ICON");
  assert.equal(readFileSync(join(path, "Contents", "MacOS", "Electron"), "utf8"), "#!binary");
  const pkg = JSON.parse(readFileSync(join(resources, "app", "package.json"), "utf8"));
  assert.deepEqual(pkg, { name: "cw-cockpit", version: "9.8.7", main: "launch.cjs" });
  assert.ok(readFileSync(join(resources, "app", "launch.cjs"), "utf8").includes(JSON.stringify(f.root)));
  assert.ok(lstatSync(join(path, "Contents", "Frameworks", "F.framework", "Versions", "Current")).isSymbolicLink());
  const plist = join(path, "Contents", "Info.plist");
  assert.deepEqual(
    f.calls.map((c) => [c.command, c.args[1]]),
    [
      ["plutil", "CFBundleName"],
      ["plutil", "CFBundleDisplayName"],
      ["plutil", "CFBundleIdentifier"],
      ["codesign", "--deep"],
    ],
  );
  assert.deepEqual(f.calls[0]?.args, ["-replace", "CFBundleName", "-string", "CW Cockpit", plist]);
  assert.deepEqual(f.calls[3]?.args, ["--force", "--deep", "--sign", "-", path]);
  // The source bundle is untouched.
  assert.equal(readFileSync(join(f.electronExe, "..", "..", "Resources", "electron.icns"), "utf8"), "ELECTRON-ICON");
});

// test/fixtures/electron-darwin-Info.plist is the unmodified Info.plist from the official
// electron-v45.0.0-darwin-arm64 release. Our belief about Electron's bundle is a hypothesis about a
// system we do not own, so it is checked against that capture, not against our fake bundle.
test("macOS: every plist key we replace, and the icon file we overwrite, exist in Electron's real Info.plist", () => {
  const real = readFileSync(new URL("./fixtures/electron-darwin-Info.plist", import.meta.url), "utf8");
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "darwin" });
  const replaced = f.calls.filter((c) => c.command === "plutil").map((c) => c.args[1] ?? "");
  assert.equal(replaced.length, 3);
  for (const key of replaced) assert.ok(real.includes(`<key>${key}</key>`), `${key} is not in Electron's Info.plist`);
  const icon = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(real)?.[1];
  assert.equal(icon, "electron.icns");
  assert.equal(readFileSync(join(path, "Contents", "Resources", icon ?? ""), "utf8"), "OUR-ICON");
  const exe = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(real)?.[1];
  assert.equal(exe, "Electron");
  assert.ok(existsSync(join(path, "Contents", "MacOS", exe ?? "")));
});

test("macOS: running it again replaces the app it made, dropping stale files", () => {
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "darwin" });
  const stale = join(path, "Contents", "Resources", "stale.txt");
  writeFileSync(stale, "x");
  installLauncher({ ...f, platform: "darwin" });
  assert.equal(existsSync(stale), false);
  assert.ok(existsSync(join(path, "Contents", "Resources", "app", "launch.cjs")));
});

test("macOS: refuses to replace an app it did not make, and leaves it alone", () => {
  const f = fixture();
  const dest = join(f.home, "Applications", "CW Cockpit.app");
  mkdirSync(join(dest, "Contents"), { recursive: true });
  writeFileSync(join(dest, "Contents", "mine.txt"), "keep");
  assert.throws(() => installLauncher({ ...f, platform: "darwin" }), /not made by cw-cockpit/);
  assert.equal(readFileSync(join(dest, "Contents", "mine.txt"), "utf8"), "keep");
  assert.equal(f.calls.length, 0);
});

test("macOS: no Electron.app to copy, or a failing plutil, is a clear error", () => {
  const f = fixture();
  assert.throws(() => installLauncher({ ...f, platform: "darwin", electronExe: "/x/dist/electron" }), /Electron\.app/);
  assert.throws(() => installLauncher({ ...f, platform: "darwin", electronExe: null }), /Electron\.app/);
  const failing = () => ({ status: 1, stdout: "boom" });
  assert.throws(
    () => installLauncher({ ...f, platform: "darwin", run: failing }),
    /plutil -replace CFBundleName failed: boom/,
  );
});

test("Linux: writes a .desktop entry that starts the CLI through a login shell, with the icon", () => {
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "linux", nodeExe: "/usr/bin/node" });
  assert.equal(path, join(f.home, ".local", "share", "applications", "cw-cockpit.desktop"));
  const text = readFileSync(path, "utf8");
  assert.match(text, /^\[Desktop Entry\]$/m);
  assert.ok(text.includes(`Exec=/bin/sh -lc 'exec /usr/bin/node ${join(f.root, "bin", "cw-cockpit.mjs")}'`));
  assert.ok(text.includes(`Icon=${join(f.root, "assets", "icon.png")}`));
  assert.match(text, /^Terminal=false$/m);
});

test("Linux: a path that would need .desktop quoting is refused instead of written wrong", () => {
  const f = fixture();
  assert.throws(() => installLauncher({ ...f, platform: "linux", nodeExe: "/opt/my node/bin/node" }), /without spaces/);
});

test("other platforms have no launcher", () => {
  const f = fixture();
  assert.throws(() => installLauncher({ ...f, platform: "win32" }), /no launcher for win32/);
  assert.throws(() => uninstallLauncher({ platform: "win32", home: f.home }), /no launcher for win32/);
});

test("uninstall: removes the app it made on macOS and reports nothing to do the second time", () => {
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "darwin" });
  assert.deepEqual(uninstallLauncher({ platform: "darwin", home: f.home }), { path, removed: true });
  assert.equal(existsSync(path), false);
  assert.deepEqual(uninstallLauncher({ platform: "darwin", home: f.home }), { path, removed: false });
});

test("uninstall: will not delete a macOS app it did not make", () => {
  const f = fixture();
  const dest = join(f.home, "Applications", "CW Cockpit.app");
  mkdirSync(dest, { recursive: true });
  assert.throws(() => uninstallLauncher({ platform: "darwin", home: f.home }), /not made by cw-cockpit/);
  assert.ok(existsSync(dest));
});

test("uninstall: removes the Linux .desktop entry", () => {
  const f = fixture();
  const { path } = installLauncher({ ...f, platform: "linux", nodeExe: "/usr/bin/node" });
  assert.deepEqual(uninstallLauncher({ platform: "linux", home: f.home }), { path, removed: true });
  assert.equal(existsSync(path), false);
});
