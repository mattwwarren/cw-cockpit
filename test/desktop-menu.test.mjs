import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopMenu } from "../desktop-menu.mjs";
import { SHORTCUTS } from "../public/lib/shortcuts.js";

const flatten = (items) =>
  items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);
/** @param {string} platform @param {(id: string) => void} [action] */
const build = (platform, action = () => {}) => flatten(desktopMenu({ platform, action }));
const menuNames = (platform) =>
  desktopMenu({ platform, action: () => {} }).map((item) => item.label?.replaceAll("&", "") ?? item.role);

test("menu accelerators equal the registry's for the platform", () => {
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
      assert.equal(item.accelerator, s.keys[key] || undefined, `${platform}: ${s.id}`);
    }
  }
});

test("every menu item shows its accelerator without registering it, so exactly one path fires", () => {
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
  assert.equal(flatten(menu).find((item) => item.id === "copy").accelerator, "Command+C");
});
