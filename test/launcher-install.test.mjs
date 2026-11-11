import assert from "node:assert/strict";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  appBundleOf,
  installLauncher,
  macAppPath,
  macPreviousPath,
  macStagingPath,
  uninstallLauncher,
} from "../launcher-install.mjs";
import { launcherFixture, useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();
/** @param {Parameters<typeof launcherFixture>[1]} [opts] */
const fixture = (opts) => launcherFixture(temp.fresh(), opts);
/** A directory that carries the ownership marker, like a bundle this command made. */
const markedDir = (/** @type {string} */ path) => {
  mkdirSync(join(path, "Contents", "Resources"), { recursive: true });
  writeFileSync(join(path, "Contents", "Resources", "cw-cockpit-launcher.json"), "{}");
};
const mac = (/** @type {ReturnType<typeof launcherFixture>} */ f) => installLauncher({ ...f, platform: "darwin" });

test("appBundleOf: the Electron.app that holds the binary, or null", () => {
  assert.equal(appBundleOf("/x/dist/Electron.app/Contents/MacOS/Electron"), "/x/dist/Electron.app");
  assert.equal(appBundleOf("/x/dist/electron"), null);
});

test("appBundleOf: a package that lives under a folder named Something.app still finds Electron's own", () => {
  const exe = "/Users/x/Tools.app/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron";
  assert.equal(appBundleOf(exe), "/Users/x/Tools.app/node_modules/electron/dist/Electron.app");
});

test("macOS: builds the app from a copy of Electron.app: the binary, links and source bundle", () => {
  const f = fixture();
  const { path } = mac(f);
  assert.equal(path, macAppPath(f.home));
  assert.equal(readFileSync(join(path, "Contents", "MacOS", "Electron"), "utf8"), "#!binary");
  assert.ok(lstatSync(join(path, "Contents", "Frameworks", "F.framework", "Versions", "Current")).isSymbolicLink());
  assert.equal(readFileSync(join(f.electronExe, "..", "..", "Resources", "electron.icns"), "utf8"), "ELECTRON-ICON");
});

test("macOS: our icon replaces Electron's, and the stub names the cockpit package", () => {
  const f = fixture();
  const resources = join(mac(f).path, "Contents", "Resources");
  assert.equal(readFileSync(join(resources, "electron.icns"), "utf8"), "OUR-ICON");
  const pkg = JSON.parse(readFileSync(join(resources, "app", "package.json"), "utf8"));
  assert.deepEqual(pkg, { name: "cw-cockpit", version: "9.8.7", main: "launch.cjs" });
  assert.ok(readFileSync(join(resources, "app", pkg.main), "utf8").includes(JSON.stringify(f.root)));
  assert.deepEqual(JSON.parse(readFileSync(join(resources, "cw-cockpit-launcher.json"), "utf8")), { root: f.root });
});

test("macOS: the plist is edited and the bundle signed in the staging copy, in that order, then swapped in", () => {
  const f = fixture();
  mac(f);
  const staging = macStagingPath(f.home);
  assert.deepEqual(
    f.calls.map((c) => [c.command, c.args[1]]),
    [
      ["plutil", "CFBundleName"],
      ["plutil", "CFBundleDisplayName"],
      ["plutil", "CFBundleIdentifier"],
      ["codesign", "--deep"],
    ],
  );
  assert.deepEqual(f.calls[0]?.args, [
    "-replace",
    "CFBundleName",
    "-string",
    "CW Cockpit",
    join(staging, "Contents", "Info.plist"),
  ]);
  assert.deepEqual(f.calls[3]?.args, ["--force", "--deep", "--sign", "-", staging]);
  assert.equal(existsSync(staging), false);
});

// test/fixtures/electron-darwin-Info.plist is the unmodified Info.plist from the official
// electron-v45.0.0-darwin-arm64 release. Our belief about Electron's bundle is a hypothesis about a
// system we do not own, so it is checked against that capture, not against our fake bundle. The
// capture covers the plist's keys and icon file name only; the rest of the layout (Frameworks,
// Resources/app loading) was read from the same release by hand and is not asserted here.
test("macOS: every plist key we replace, and the icon file we overwrite, exist in Electron's real Info.plist", () => {
  const real = readFileSync(new URL("./fixtures/electron-darwin-Info.plist", import.meta.url), "utf8");
  const f = fixture();
  const { path } = mac(f);
  const replaced = f.calls.filter((c) => c.command === "plutil").map((c) => c.args[1] ?? "");
  assert.equal(replaced.length, 3);
  for (const key of replaced) assert.ok(real.includes(`<key>${key}</key>`), `${key} is not in Electron's Info.plist`);
  const icon = /<key>CFBundleIconFile<\/key>\s*<string>([^<]+)<\/string>/.exec(real)?.[1];
  assert.equal(icon, "electron.icns");
  assert.equal(readFileSync(join(path, "Contents", "Resources", icon ?? ""), "utf8"), "OUR-ICON");
  assert.equal(/<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(real)?.[1], "Electron");
});

test("macOS: running it again replaces the app it made, dropping stale files", () => {
  const f = fixture();
  const { path } = mac(f);
  const stale = join(path, "Contents", "Resources", "stale.txt");
  writeFileSync(stale, "x");
  mac(f);
  assert.equal(existsSync(stale), false);
  assert.equal(existsSync(macPreviousPath(f.home)), false);
  assert.ok(existsSync(join(path, "Contents", "Resources", "app", "launch.cjs")));
});

test("macOS: a failing codesign leaves the working app in place and nothing half-built behind", () => {
  const f = fixture();
  const { path } = mac(f);
  const working = join(path, "Contents", "Resources", "keep.txt");
  writeFileSync(working, "still here");
  const failing = launcherFixture(temp.fresh(), { failOn: "codesign" });
  assert.throws(() => mac({ ...failing, home: f.home }), /codesign \(ad hoc\) failed: boom/);
  assert.equal(readFileSync(working, "utf8"), "still here");
  assert.equal(existsSync(macStagingPath(f.home)), false);
  assert.equal(existsSync(macPreviousPath(f.home)), false);
  assert.doesNotThrow(() => mac(f)); // and a retry is not blocked
});

test("macOS: a tool that cannot be started (no exit status) is reported, not swallowed", () => {
  assert.throws(
    () => mac(fixture({ failOn: "plutil", status: null })),
    /plutil -replace CFBundleName failed: exit null/,
  );
  assert.throws(() => mac(fixture({ failOn: "plutil" })), /plutil -replace CFBundleName failed: boom/);
});

test("macOS: a missing icon fails before anything is deleted", () => {
  const f = fixture();
  const { path } = mac(f);
  const keep = join(path, "Contents", "Resources", "keep.txt");
  writeFileSync(keep, "still here");
  const broken = launcherFixture(temp.fresh());
  rmSync(join(broken.root, "assets", "icon.icns"));
  assert.throws(() => mac({ ...broken, home: f.home }), /icon is missing/);
  assert.equal(readFileSync(keep, "utf8"), "still here");
});

test("macOS: refuses to replace an app it did not make, and leaves it alone", () => {
  const f = fixture();
  const dest = macAppPath(f.home);
  mkdirSync(join(dest, "Contents"), { recursive: true });
  writeFileSync(join(dest, "Contents", "mine.txt"), "keep");
  assert.throws(() => mac(f), /not made by cw-cockpit/);
  assert.equal(readFileSync(join(dest, "Contents", "mine.txt"), "utf8"), "keep");
  assert.equal(f.calls.length, 0);
});

test("macOS: no Electron.app to copy is a clear error", () => {
  const f = fixture();
  assert.throws(() => installLauncher({ ...f, platform: "darwin", electronExe: "/x/dist/electron" }), /Electron\.app/);
  assert.throws(() => installLauncher({ ...f, platform: "darwin", electronExe: null }), /Electron\.app/);
});

test("other platforms have no launcher", () => {
  const f = fixture();
  assert.throws(() => installLauncher({ ...f, platform: "win32" }), /no launcher for win32/);
  assert.throws(() => uninstallLauncher({ platform: "win32", home: f.home }), /no launcher for win32/);
});

test("uninstall: removes the macOS app it made, and any half-built copy, then reports nothing to do", () => {
  const f = fixture();
  const { path } = mac(f);
  markedDir(macStagingPath(f.home));
  assert.deepEqual(uninstallLauncher({ platform: "darwin", home: f.home }), { path, removed: true });
  assert.equal(existsSync(path), false);
  assert.equal(existsSync(macStagingPath(f.home)), false);
  assert.deepEqual(uninstallLauncher({ platform: "darwin", home: f.home }), { path, removed: false });
});

test("uninstall: will not delete a macOS app it did not make", () => {
  const f = fixture();
  const dest = macAppPath(f.home);
  mkdirSync(dest, { recursive: true });
  assert.throws(() => uninstallLauncher({ platform: "darwin", home: f.home }), /not made by cw-cockpit/);
  assert.ok(existsSync(dest));
});

test("macOS: if the final rename fails, the old app is put back and nothing is left behind", () => {
  const f = fixture();
  const { path } = mac(f);
  const keep = join(path, "Contents", "Resources", "keep.txt");
  writeFileSync(keep, "old app");
  // The last call before the swap removes the staging bundle, so renaming it into place fails.
  const sabotage = launcherFixture(temp.fresh());
  const run = (/** @type {string} */ command, /** @type {string[]} */ args) => {
    if (command === "codesign") rmSync(args.at(-1) ?? "", { recursive: true, force: true });
    return { status: 0, stdout: "" };
  };
  assert.throws(() => mac({ ...sabotage, home: f.home, run }), /ENOENT/);
  assert.equal(readFileSync(keep, "utf8"), "old app");
  assert.equal(existsSync(macPreviousPath(f.home)), false);
  assert.equal(existsSync(macStagingPath(f.home)), false);
});

test("macOS: a run that died between the swap's two renames is repaired, so a failing retry still leaves the app", () => {
  const f = fixture();
  const { path } = mac(f);
  const keep = join(path, "Contents", "Resources", "keep.txt");
  writeFileSync(keep, "old app");
  renameSync(path, macPreviousPath(f.home)); // the state after the first rename and a crash
  const failing = launcherFixture(temp.fresh(), { failOn: "codesign" });
  assert.throws(() => mac({ ...failing, home: f.home }), /codesign/);
  assert.equal(readFileSync(keep, "utf8"), "old app"); // restored to dest, then the failed build left it alone
  assert.equal(existsSync(macPreviousPath(f.home)), false);
});

test("macOS: a stale half-built copy of ours is cleared by the next install", () => {
  const f = fixture();
  markedDir(macStagingPath(f.home));
  writeFileSync(join(macStagingPath(f.home), "debris.txt"), "x");
  const { path } = mac(f);
  assert.equal(existsSync(macStagingPath(f.home)), false);
  assert.ok(existsSync(join(path, "Contents", "Resources", "app", "launch.cjs")));
});

test("macOS: a folder with the set-aside name that is not ours is never deleted", () => {
  const f = fixture();
  const theirs = macPreviousPath(f.home);
  mkdirSync(join(theirs, "Contents"), { recursive: true });
  writeFileSync(join(theirs, "Contents", "mine.txt"), "keep");
  assert.throws(() => mac(f), /not made by cw-cockpit/);
  assert.equal(readFileSync(join(theirs, "Contents", "mine.txt"), "utf8"), "keep");
  assert.equal(f.calls.length, 0);
});

test("uninstall: a foreign app next to our leftovers is refused and NOTHING is deleted", () => {
  const f = fixture();
  const dest = macAppPath(f.home);
  mkdirSync(dest, { recursive: true });
  markedDir(macStagingPath(f.home));
  assert.throws(() => uninstallLauncher({ platform: "darwin", home: f.home }), /not made by cw-cockpit/);
  assert.ok(existsSync(dest));
  assert.ok(existsSync(macStagingPath(f.home)));
});

test("uninstall: a foreign folder with the set-aside name is refused and left alone", () => {
  const f = fixture();
  const { path } = mac(f);
  mkdirSync(macPreviousPath(f.home), { recursive: true });
  assert.throws(() => uninstallLauncher({ platform: "darwin", home: f.home }), /not made by cw-cockpit/);
  assert.ok(existsSync(path));
  assert.ok(existsSync(macPreviousPath(f.home)));
});

test("uninstall: also removes our set-aside app when a crash left nothing at the app's own path", () => {
  const f = fixture();
  const { path } = mac(f);
  renameSync(path, macPreviousPath(f.home));
  assert.deepEqual(uninstallLauncher({ platform: "darwin", home: f.home }), { path, removed: true });
  assert.equal(existsSync(macPreviousPath(f.home)), false);
});

test("a hidden leftover without its marker is refused with how to clear it, and the app's own path is not given that advice", () => {
  const f = fixture();
  mkdirSync(macStagingPath(f.home), { recursive: true }); // cut short before the marker, say
  assert.throws(
    () => mac(f),
    (err) => {
      assert.match(String(err), /not made by cw-cockpit/);
      assert.ok(String(err).includes(`rm -rf "${macStagingPath(f.home)}"`));
      return true;
    },
  );
  rmSync(macStagingPath(f.home), { recursive: true });
  mkdirSync(macAppPath(f.home), { recursive: true }); // the user's own app of that name
  assert.throws(
    () => mac(f),
    (err) => {
      assert.match(String(err), /move it away first/);
      assert.ok(!String(err).includes("rm -rf"), "never advise deleting the app's own path");
      return true;
    },
  );
});
