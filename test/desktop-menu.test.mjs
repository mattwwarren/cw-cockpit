import assert from "node:assert/strict";
import { test } from "node:test";
import { desktopMenu } from "../desktop-menu.mjs";

const flatten = (items) =>
  items.flatMap((item) => [item, ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])]);

test("desktop menu exposes quit and preserves shell control shortcuts", () => {
  const items = flatten(desktopMenu({ platform: "linux", action: () => {}, shortcuts: () => {} }));
  assert.equal(items.find((item) => item.role === "quit").accelerator, "Control+Q");
  assert.equal(items.find((item) => item.role === "close").accelerator, "Alt+F4");
  for (const item of items) {
    assert.ok(!["Control+C", "Control+Z", "Control+R", "Control+A", "Control+W"].includes(item.accelerator));
  }
  assert.equal(items.find((item) => item.label === "&Copy").accelerator, "Control+Shift+C");
  assert.equal(items.find((item) => item.role === "reload").accelerator, "CommandOrControl+Shift+R");
});

test("native custom menu actions dispatch the renderer command", () => {
  const actions = [];
  let help = false;
  const items = flatten(
    desktopMenu({
      action: (name) => actions.push(name),
      shortcuts: () => {
        help = true;
      },
    }),
  );
  for (const item of items) if (item.click) item.click(null, null, null);
  assert.ok(actions.includes("new-tab"));
  assert.ok(actions.includes("edit-servers"));
  assert.ok(actions.includes("toggle-servers"));
  assert.ok(actions.includes("close-pane"));
  assert.equal(help, true);
});

test("macOS uses the native application menu and Command editing shortcuts", () => {
  const menu = desktopMenu({ platform: "darwin", action: () => {}, shortcuts: () => {} });
  assert.equal(menu[0].role, "appMenu");
  assert.equal(flatten(menu).find((item) => item.label === "&Copy").accelerator, "Command+C");
});
