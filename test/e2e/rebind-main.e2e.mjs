// Rebound shortcuts of the main process (quit, zoom...; config.json `keybindings`) in the running app.
//
// Acceptance criteria:
//  1. The native menu shows the keys the file had at launch.
//  2. Only the new key acts. The key it replaced reaches the terminal, and a replaced shortcut's extra
//     keys (Ctrl+Shift+= for zoom in) go with it.
//  3. A later hand edit changes the editor's list, which says it needs a restart, and nothing else: the
//     keys from launch still act, the new one reaches the terminal, and Help shows the one that acts.
//  4. The new quit key quits.
//  5. An invalid value leaves the default key, in the menu and in effect, and logs one warning.
//
// macOS is not covered: only the menu template is tested for it (test/desktop-menu.test.mjs).

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { openShell, sessionOf, sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit, pressNativeKey } from "./harness.mjs";
import { screen, startByteViewer } from "./terminal-byte-viewer.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const menuKey = (/** @type {Cockpit} */ c, /** @type {string} */ id) =>
  c.app.evaluate(({ Menu }, item) => Menu.getApplicationMenu()?.getMenuItemById(item)?.accelerator, id);
const zoomLevel = (/** @type {Cockpit} */ c) =>
  c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomLevel());

/** Presses a key and waits for the app to exit. Listens first, so a quick exit is not missed. */
async function quitsOn(/** @type {Cockpit} */ c, /** @type {string} */ chord) {
  const exited = new Promise((resolve) => c.app.process().once("exit", resolve));
  await pressNativeKey(c.app, chord);
  await Promise.race([exited, sleep(5000).then(() => Promise.reject(new Error(`${chord} did not quit the app`)))]);
}

/** Opens the launcher editor on its shortcut list, screenshots it, closes it; returns the row and the hint. */
async function readShortcutList(/** @type {Cockpit} */ c, /** @type {string} */ id) {
  await c.page.locator("#treeconfig").click();
  const editor = c.page.getByRole("dialog", { name: "Launchers" });
  await editor.getByRole("option", { name: /General/ }).click();
  await editor.locator("summary", { hasText: "Keyboard shortcuts" }).click();
  const row = editor.locator(".ce-keys > div").filter({ has: c.page.getByText(id, { exact: true }) });
  const keys = await row.locator("dd").textContent();
  const hint = await editor.locator(".ce-keybindings .ce-hint").textContent();
  await row.scrollIntoViewIfNeeded();
  await c.shot("main-shortcuts-in-editor");
  await editor.getByRole("button", { name: "Close", exact: true }).click();
  await editor.waitFor({ state: "hidden" });
  return { keys, hint };
}

/** The Help text. Help is a native dialog, so it is recorded instead of shown. */
async function helpText(/** @type {Cockpit} */ c) {
  await c.app.evaluate(({ dialog, Menu }) => {
    dialog.showMessageBox = /** @type {any} */ (
      async (/** @type {unknown} */ _win, /** @type {{ detail: string }} */ options) => {
        Object.assign(globalThis, { helpDetail: options.detail });
        return { response: 0, checkboxChecked: false };
      }
    );
    Menu.getApplicationMenu()?.getMenuItemById("show-shortcuts")?.click();
  });
  const read = () => c.app.evaluate(() => /** @type {{ helpDetail?: string }} */ (globalThis).helpDetail);
  return String(await until("Help to open", read));
}

test("rebound main shortcuts act from launch; a later edit waits for the restart", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    keybindings: { quit: { linux: "Control+Alt+J" }, "zoom-in": { linux: "Control+Alt+K" } },
  });
  try {
    assert.equal(await menuKey(c, "quit"), "Control+Alt+J");
    assert.equal(await menuKey(c, "zoom-in"), "Control+Alt+K");

    await openShell(c, "alpha");
    const session = sessionOf(c).slice(1, -1);
    await startByteViewer(c, session, "rebind-main.e2e");
    const typed = (/** @type {string} */ caret) => screen(c, session).split(caret).length - 1;
    const reaches = (/** @type {string} */ key, /** @type {string} */ caret, /** @type {number} */ count) =>
      until(
        () => `${key} to reach the terminal; screen was:\n${screen(c, session)}`,
        () => typed(caret) === count,
      );

    await pressNativeKey(c.app, "Control+Q");
    await reaches("the old quit key", "^Q", 1);

    for (const chord of ["Control+=", "Control+Shift+=", "Control+Alt+K"]) await pressNativeKey(c.app, chord);
    await until("the new key to zoom in", async () => ((await zoomLevel(c)) ?? 0) > 0);
    assert.equal(await zoomLevel(c), 0.5, "one step: neither old key zoomed");
    await pressNativeKey(c.app, "Control+0");
    await until("Ctrl+0 to reset the zoom", async () => (await zoomLevel(c)) === 0);

    const config = JSON.parse(readFileSync(c.configPath, "utf8"));
    config.keybindings.quit.linux = "Control+Alt+M";
    writeFileSync(c.configPath, JSON.stringify(config));
    const { keys, hint } = await readShortcutList(c, "quit");
    assert.equal(keys, "Ctrl+Alt+M", "the list shows the file");
    assert.match(hint ?? "", /apply after a restart/);

    await focusTerminal(c.page);
    await pressNativeKey(c.app, "Control+Q");
    await reaches("the default quit key", "^Q", 2);
    await pressNativeKey(c.app, "Control+Alt+M");
    await reaches("the quit key that waits for a restart", "^[^M", 1);
    const help = await helpText(c);
    assert.ok(help.includes("Quit — Ctrl+Alt+J"), help);

    await quitsOn(c, "Control+Alt+J");
  } finally {
    await c.close();
  }
});

test("an invalid main shortcut keeps its default and logs one warning", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], keybindings: { quit: { linux: "Control+C" } } });
  try {
    assert.equal(await menuKey(c, "quit"), "Control+Q");
    const warnings = c
      .output()
      .split("\n")
      .filter((line) => line.includes("keybindings.quit.linux"));
    assert.equal(warnings.length, 1, c.output());
    await quitsOn(c, "Control+Q");
  } finally {
    await c.close();
  }
});
