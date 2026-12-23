import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopMenu } from "../desktop-menu.mjs";
import { resolveKeybindings } from "../public/lib/keybindings.js";
import { SHORTCUTS } from "../public/lib/shortcuts.js";

const flatten = (items) =>
  items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
/** @param {string} platform @param {(id: string) => void} [action] */
const build = (platform, action = () => {}) => flatten(desktopMenu({ platform, action }));
/** The menu for a config's `keybindings` block. @param {string} platform @param {unknown} overrides @param {(id: string) => void} [action] */
const buildWith = (platform, overrides, action = () => {}) =>
  desktopMenu({ platform, action, shortcuts: resolveKeybindings(overrides).shortcuts });
const menuNames = (platform) =>
  desktopMenu({ platform, action: () => {} }).map((item) => item.label?.replaceAll("&", "") ?? item.role);

test("menu accelerators equal the registry's for the platform, except app-scope ones on macOS", () => {
  for (const [platform, key] of [
    ["linux", "linux"],
    ["win32", "linux"],
    ["darwin", "mac"],
  ]) {
    const items = build(platform);
    for (const s of SHORTCUTS.filter((x) => x.menu)) {
      // macOS gets Quit from the native application menu instead of a File item.
      if (key === "mac" && s.id === "quit") continue;
      const item = items.find((i) => i.id === s.id);
      assert.ok(item, `${platform}: no menu item for ${s.id}`);
      const shown = key === "mac" && s.scope === "app" ? undefined : s.keys[key] || undefined;
      assert.equal(item.accelerator, shown, `${platform}: ${s.id}`);
    }
  }
});

test("every accelerator is marked display-only, so exactly one path fires where that is honoured", () => {
  for (const platform of ["linux", "darwin"])
    for (const item of build(platform)) if (item.accelerator) assert.equal(item.registerAccelerator, false, item.id);
});

test("menu has the usual top-level menus and no Alt+F4 / role accelerators", () => {
  assert.deepEqual(menuNames("linux"), ["File", "Edit", "View", "Terminal", "Window", "Help"]);
  assert.deepEqual(menuNames("darwin"), ["appMenu", "File", "Edit", "View", "Terminal", "Window", "Help"]);
  for (const item of build("linux")) {
    assert.notEqual(item.accelerator, "Alt+F4");
    assert.ok(!item.role || item.role === "about", `unexpected role ${item.role}`);
  }
});

test("Quit and Restart Cockpit are in the File menu on Linux", () => {
  const file = /** @type {any} */ (
    desktopMenu({ platform: "linux", action: () => {} }).find((i) => i.label === "&File")
  );
  const labels = file.submenu.map((i) => i.label);
  assert.ok(labels.includes("&Quit"));
  assert.ok(labels.includes("&Restart Cockpit"));
  assert.equal(file.submenu.find((i) => i.id === "quit").accelerator, "Control+Q");
});

test("clicking a menu item reports its registry id", () => {
  /** @type {string[]} */
  const actions = [];
  for (const item of build("linux", (id) => void actions.push(id))) if (item.click) item.click(null, null, null);
  for (const s of SHORTCUTS.filter((x) => x.menu)) assert.ok(actions.includes(s.id), s.id);
  assert.equal(new Set(actions).size, actions.length, "an id was reported twice");
});

test("macOS uses the native application menu and Command editing shortcuts", () => {
  const menu = desktopMenu({ platform: "darwin", action: () => {} });
  assert.equal(menu[0].role, "appMenu");
  assert.equal(flatten(menu).find((item) => item.id === "paste").accelerator, "Command+V");
});

test("an override shows its key; an unbound shortcut shows none and can still be clicked", () => {
  /** @type {string[]} */
  const clicked = [];
  const overrides = { quit: { linux: "Control+Alt+J" }, "new-tab": { linux: "Control+Alt+K" }, reload: null };
  const items = flatten(buildWith("linux", overrides, (id) => void clicked.push(id)));
  const item = (/** @type {string} */ id) => items.find((i) => i.id === id);
  assert.equal(item("quit").accelerator, "Control+Alt+J");
  assert.equal(item("new-tab").accelerator, "Control+Alt+K");
  assert.equal("accelerator" in item("reload"), false);
  assert.equal("registerAccelerator" in item("reload"), false);
  item("reload").click(null, null, null);
  assert.deepEqual(clicked, ["reload"]);
});

test("macOS: no app-scope item has an accelerator, which macOS would register and the page can rebind live", () => {
  const overrides = { "new-tab": { mac: "Command+Alt+K" }, reload: { mac: "Command+Alt+J" } };
  /** @type {string[]} */
  const clicked = [];
  const items = flatten(buildWith("darwin", overrides, (id) => void clicked.push(id)));
  const appItems = SHORTCUTS.filter((s) => s.scope === "app" && s.menu).map((s) => items.find((i) => i.id === s.id));
  for (const item of appItems) assert.equal("accelerator" in item, false, item.id);
  // Main-scope keys do not change while the app runs, so theirs stay truthful and are shown.
  assert.equal(items.find((i) => i.id === "reload").accelerator, "Command+Alt+J");
  items.find((i) => i.id === "new-tab").click(null, null, null);
  assert.deepEqual(clicked, ["new-tab"]);
});

test("macOS: the native application menu stays while Quit has its default key", () => {
  for (const overrides of [{}, { quit: { linux: "Control+Alt+J" } }, { reload: null }]) {
    const menu = buildWith("darwin", overrides);
    assert.equal(menu[0].role, "appMenu", JSON.stringify(overrides));
    assert.equal(
      flatten(menu).find((i) => i.id === "quit"),
      undefined,
    );
  }
});

test("macOS: a rebound or unbound Quit gets an application menu without the native Cmd+Q item", () => {
  for (const [mac, accelerator] of [
    ["Command+Alt+J", "Command+Alt+J"],
    ["", undefined],
  ]) {
    /** @type {string[]} */
    const clicked = [];
    const menu = buildWith("darwin", { quit: { mac } }, (id) => void clicked.push(id));
    const items = flatten(menu);
    const [, ...appMenu] = flatten(menu.slice(0, 1));
    assert.equal(menu[0].label, "cw cockpit", "Electron needs a label on a top-level item without a role");
    assert.deepEqual(
      items.filter((i) => i.role === "appMenu" || i.role === "quit"),
      [],
    );
    const roles = ["about", "services", "hide", "hideOthers", "unhide"];
    assert.deepEqual(
      appMenu.flatMap((i) => i.role ?? []),
      roles,
    );
    const quits = items.filter((i) => i.id === "quit");
    assert.equal(quits.length, 1, "in the application menu only");
    assert.equal(appMenu.at(-1), quits[0]);
    assert.equal(quits[0].accelerator, accelerator);
    quits[0].click(null, null, null);
    assert.deepEqual(clicked, ["quit"]);
  }
});
