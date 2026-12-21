// Main's side of the theme: what nativeTheme gets for each choice, and the Linux fallback that asks
// the desktop settings when Electron reports light on a dark desktop.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDesktopTheme, desktopPrefersDark, execRunner, registerDesktopTheme } from "../desktop-theme.mjs";

/** A runner that answers `gsettings get <schema> <key>` from a table; a missing key fails like a missing tool. */
const settings = (/** @type {Record<string, string>} */ table, /** @type {string[][]} */ calls = []) =>
  /** @type {import("../desktop-theme.mjs").Runner} */ (
    async (file, args) => {
      calls.push([file, ...args]);
      const value = file === "gsettings" ? table[args[2] ?? ""] : undefined;
      if (value === undefined) throw new Error("not found");
      return `${value}\n`;
    }
  );
const native = (/** @type {boolean} */ systemDark) => {
  const theme = {
    themeSource: /** @type {"system" | "light" | "dark"} */ ("system"),
    // Electron's own reading of the desktop is only seen while the source is "system".
    get shouldUseDarkColors() {
      return this.themeSource === "dark" || (this.themeSource === "system" && systemDark);
    },
  };
  return theme;
};

test("the desktop settings: color-scheme decides when set, else a dark GTK theme, else not dark", async () => {
  assert.equal(await desktopPrefersDark(settings({ "color-scheme": "'prefer-dark'" })), true);
  assert.equal(
    await desktopPrefersDark(settings({ "color-scheme": "'prefer-light'", "gtk-theme": "'Adwaita-dark'" })),
    false,
  );
  assert.equal(
    await desktopPrefersDark(settings({ "color-scheme": "'default'", "gtk-theme": "'Greybird-geeko-dark'" })),
    true,
  );
  assert.equal(await desktopPrefersDark(settings({ "color-scheme": "'default'", "gtk-theme": "'Adwaita'" })), false);
  assert.equal(
    await desktopPrefersDark(settings({ "gtk-theme": "'Arc-Dark'" })),
    true,
    "no color-scheme key (older GNOME)",
  );
  assert.equal(await desktopPrefersDark(settings({})), false, "no gsettings: not dark, never an error");
});

test("the probe runs gsettings with a fixed argv and nothing from the page", async () => {
  const calls = /** @type {string[][]} */ ([]);
  await desktopPrefersDark(settings({ "color-scheme": "'default'", "gtk-theme": "'x'" }, calls));
  assert.deepEqual(calls, [
    ["gsettings", "get", "org.gnome.desktop.interface", "color-scheme"],
    ["gsettings", "get", "org.gnome.desktop.interface", "gtk-theme"],
  ]);
});

test("an explicit light or dark is nativeTheme's source on every platform, and no settings are read", async () => {
  for (const platform of ["linux", "darwin", "win32"]) {
    const calls = /** @type {string[][]} */ ([]);
    const nativeTheme = native(false);
    const theme = createDesktopTheme({
      nativeTheme,
      platform,
      run: settings({ "color-scheme": "'prefer-dark'" }, calls),
    });
    await theme.set("dark");
    assert.equal(nativeTheme.themeSource, "dark", platform);
    await theme.set("light");
    assert.equal(nativeTheme.themeSource, "light", platform);
    assert.deepEqual(calls, []);
  }
});

test("system on Linux where Electron sees light but the desktop is dark: dark; and back when the desktop is light", async () => {
  const table = { "color-scheme": "'prefer-dark'" };
  const nativeTheme = native(false);
  const theme = createDesktopTheme({ nativeTheme, platform: "linux", run: async (f, a) => settings(table)(f, a) });
  await theme.set("system");
  assert.equal(nativeTheme.themeSource, "dark");
  table["color-scheme"] = "'prefer-light'";
  await theme.refresh();
  assert.equal(nativeTheme.themeSource, "system", "the desktop went light: Electron's own reading again");
  await theme.set("light");
  await theme.set("system");
  assert.equal(nativeTheme.themeSource, "system");
});

test("system where Electron already sees dark, on macOS, or with no usable settings: Electron's own answer", async () => {
  const calls = /** @type {string[][]} */ ([]);
  const dark = native(true);
  await createDesktopTheme({
    nativeTheme: dark,
    platform: "linux",
    run: settings({ "color-scheme": "'prefer-light'" }, calls),
  }).set("system");
  assert.equal(dark.themeSource, "system");
  const mac = native(false);
  await createDesktopTheme({
    nativeTheme: mac,
    platform: "darwin",
    run: settings({ "color-scheme": "'prefer-dark'" }, calls),
  }).set("system");
  assert.equal(mac.themeSource, "system");
  assert.deepEqual(calls, [], "settings are only a Linux fallback, and only when Electron says light");
  const none = native(false);
  await createDesktopTheme({ nativeTheme: none, platform: "linux", run: settings({}) }).set("system");
  assert.equal(none.themeSource, "system");
});

test("a slow settings read cannot override a choice made meanwhile", async () => {
  const nativeTheme = native(false);
  /** @type {() => void} */
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  const theme = createDesktopTheme({
    nativeTheme,
    platform: "linux",
    run: async () => {
      await gate;
      return "'prefer-dark'\n";
    },
  });
  const pending = theme.set("system");
  await theme.set("light");
  release();
  await pending;
  assert.equal(nativeTheme.themeSource, "light");
});

test("the page may only send a known theme; focus re-reads the desktop only for system", async () => {
  /** @type {((...args: unknown[]) => void) | undefined} */
  let handler;
  /** @type {(() => void) | undefined} */
  let focus;
  const origin = "http://127.0.0.1:1234";
  const win = {
    isDestroyed: () => false,
    webContents: {},
    on: (/** @type {string} */ event, /** @type {() => void} */ fn) => {
      if (event === "focus") focus = fn;
    },
  };
  const ipcMain = { on: (_channel, fn) => (handler = fn) };
  const nativeTheme = native(false);
  const calls = /** @type {string[][]} */ ([]);
  registerDesktopTheme({
    ipcMain: /** @type {any} */ (ipcMain),
    win: /** @type {any} */ (win),
    origin,
    nativeTheme: /** @type {any} */ (nativeTheme),
    platform: "linux",
    run: settings({ "color-scheme": "'prefer-dark'" }, calls),
  });
  const event = { sender: win.webContents, senderFrame: { url: `${origin}/` } };
  handler?.(event, "purple");
  handler?.(event, { toString: () => "dark" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeTheme.themeSource, "system", "an unknown theme changes nothing");
  handler?.(event, "dark");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeTheme.themeSource, "dark");
  assert.deepEqual(calls, []);
  focus?.();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [], "an explicit theme never reads the desktop");
  handler?.(event, "system");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeTheme.themeSource, "dark", "system, desktop dark: the fallback");
  assert.ok(calls.length > 0);
  handler?.({ sender: {}, senderFrame: { url: `${origin}/` } }, "light");
  handler?.({ sender: win.webContents, senderFrame: { url: "http://127.0.0.1:12345/" } }, "light");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nativeTheme.themeSource, "dark", "a foreign sender or origin is ignored (ipc.mjs)");
});

test("the real runner gives stdout without a shell, and rejects when the program is missing", async () => {
  assert.equal(await execRunner(process.execPath, ["-p", "'a b' + ';' + 1"]), "a b;1\n");
  await assert.rejects(execRunner("cockpit-no-such-program", []));
});
