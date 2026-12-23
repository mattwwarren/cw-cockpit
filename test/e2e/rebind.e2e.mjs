// Rebound app shortcuts (config.json `keybindings`) in the running app.
//
// Acceptance criteria:
//  1. After an app shortcut is rebound and the editor saves, the new key acts and the old one does not,
//     with no reload. Proved on Linux only: macOS keeps native menu accelerators registered (#114).
//  2. While a terminal has focus the old key reaches the terminal, the new one does not, and protected
//     terminal keys still do.
//  3. Help shows the keys in effect, has no line for an unbound shortcut, and still shows the default
//     of a shortcut the main process runs.
//  4. A hand edit of config.json applies when the launcher editor is opened, with nothing saved.

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { keysById } from "../../public/lib/keybindings.js";
import { SHORTCUTS } from "../../public/lib/shortcuts.js";
import {
  button,
  configApi,
  dialog,
  field,
  launch,
  openEditor,
  option,
  saved,
  saveEnabled,
} from "./config-editor-kit.mjs";
import { openShell, sessionOf, until } from "./flows.mjs";
import { focusTerminal } from "./harness.mjs";
import { screen, startByteViewer } from "./terminal-byte-viewer.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
/** The tmux session of alpha's shell. */
let session = "";

before(async () => {
  c = await launch({ workspaceDirs: ["alpha", "beta"] });
  await openShell(c, "alpha");
  session = sessionOf(c).slice(1, -1);
  await openShell(c, "beta");
});
after(async () => {
  await c?.close();
});

const activeIndex = () =>
  c.page.evaluate(() => [...document.querySelectorAll("#tabs .tab")].findIndex((t) => t.classList.contains("active")));
const alphaActive = () => until("alpha to be the active tab", async () => (await activeIndex()) === 0);
const betaActive = (/** @type {string} */ after) =>
  until(`${after} to activate beta`, async () => (await activeIndex()) === 1);
async function selectAlpha() {
  await c.page.locator("#tabs .tab").first().locator(".tabmain").click();
  await alphaActive();
  await focusTerminal(c.page);
}
const writeBindings = (/** @type {unknown} */ keybindings) =>
  writeFileSync(c.configPath, JSON.stringify({ ...saved(), keybindings }));
async function closeEditor() {
  await button("Close").click();
  await dialog().waitFor({ state: "hidden" });
}
/** How many Tab bytes the terminal has printed. */
const tabsTyped = () => (screen(c, session).match(/\^I/g) ?? []).length;
const tabReaches = (/** @type {number} */ count, /** @type {string} */ key) =>
  until(
    () => `${key} to reach the terminal as ^I; screen was:\n${screen(c, session)}`,
    () => tabsTyped() === count,
  );

test("saving in the editor applies the file's app shortcuts to the page, the terminals and Help", async () => {
  writeBindings({ "next-tab": { linux: "Control+Alt+K" }, "toggle-servers": null });

  // Opening the editor applies the file too (the next test). Hand the page the defaults here, so only
  // the save can be what applies the new keys.
  await c.page.route(configApi, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    const body = { ...(await response.json()), effectiveBindings: keysById(SHORTCUTS) };
    return route.fulfill({ response, json: body });
  });
  await openEditor();
  await option(/General/).click();
  await field("Theme").selectOption("dark");
  assert.equal(await saveEnabled(), true);
  await button("Save").click();
  // The table is assigned just before the appearance, so the theme shows that the new keys are live.
  await until("the saved theme to apply", () =>
    c.page.evaluate(() => document.documentElement.dataset.theme === "dark"),
  );
  await closeEditor();
  await c.page.unroute(configApi);

  await selectAlpha();
  await startByteViewer(c, session, "rebind.e2e");
  assert.equal(tabsTyped(), 0);

  await c.page.keyboard.press("Control+Alt+K");
  await betaActive("the new key");

  await selectAlpha();
  await c.page.keyboard.press("Control+Tab");
  await tabReaches(1, "the old key");
  assert.equal(await activeIndex(), 0, "the old key no longer changes the tab");

  await c.page.keyboard.press("Control+Shift+J");
  await c.page.keyboard.press("Tab");
  await tabReaches(2, "Tab");
  assert.equal(await c.page.locator("#servers[open]").count(), 0, "an unbound shortcut does nothing");
  // The page draws a moment after tmux has the bytes: wait, so the picture shows them.
  await until("the page to draw both Tabs", async () =>
    (await c.page.locator(".tabview.active .pane.focused .xterm-rows").textContent())?.includes("^I^I"),
  );
  await c.shot("rebound");

  // A protected key still reaches the terminal: Ctrl+C ends the viewer and the shell is back.
  await c.page.keyboard.press("Control+c");
  await c.page.keyboard.type("echo ok");
  await c.page.keyboard.press("Enter");
  await c.waitForTerminal(/^ok$/m);

  // Help is a native dialog, so it is recorded instead of shown.
  await c.app.evaluate(({ dialog: native, Menu }) => {
    native.showMessageBox = /** @type {any} */ (
      async (/** @type {unknown} */ _win, /** @type {{ detail: string }} */ options) => {
        Object.assign(globalThis, { helpDetail: options.detail });
        return { response: 0, checkboxChecked: false };
      }
    );
    Menu.getApplicationMenu()?.getMenuItemById("show-shortcuts")?.click();
  });
  const help = String(
    await until("Help to open", () =>
      c.app.evaluate(() => /** @type {{ helpDetail?: string }} */ (globalThis).helpDetail),
    ),
  );
  assert.ok(help.includes("Next Tab — Ctrl+Alt+K, Ctrl+PageDown"), help);
  assert.ok(!help.includes("Toggle Servers"), help);
  assert.ok(help.includes("Quit — Ctrl+Q"), help);
});

test("a hand edit applies when the launcher editor is opened, with nothing saved", async () => {
  writeBindings({ "next-tab": { linux: "Control+Alt+M" } });
  await selectAlpha();
  await c.page.keyboard.press("Control+Alt+K");
  await betaActive("the key still in effect (writing the file alone applies nothing)");

  await openEditor();
  await closeEditor();

  await selectAlpha();
  await c.page.keyboard.press("Control+Alt+M");
  await betaActive("the hand-edited key");
  await c.page.keyboard.press("Control+Alt+K");
  assert.equal(await activeIndex(), 1, "the key it replaced no longer changes the tab");

  // The server-command file has no keybindings: opening its editor leaves the keys in effect alone.
  /** @type {string[]} */
  const pageErrors = [];
  c.page.on("pageerror", (error) => void pageErrors.push(error.message));
  await c.page.keyboard.press("Control+Shift+,");
  const servers = c.page.getByRole("dialog", { name: "Server commands" });
  await servers.getByRole("listbox").waitFor();
  await saveEnabled(servers);
  await servers.getByRole("button", { name: "Close", exact: true }).click();
  await servers.waitFor({ state: "hidden" });
  await selectAlpha();
  await c.page.keyboard.press("Control+Alt+M");
  await betaActive("the hand-edited key, after the server-command editor");
  assert.deepEqual(pageErrors, []);
});
