// Ctrl+Tab while focus is inside the Servers drawer (UX-CONVENTIONS.md "Servers drawer").
//
// Acceptance criteria:
//  - With focus in the Servers drawer (a server's terminal), Ctrl+Tab / Ctrl+Shift+Tab (and Ctrl+PageDown /
//    Ctrl+PageUp) cycle the drawer's server tabs, wrapping, and leave the work tabs alone.
//  - With focus anywhere else, the same keys cycle the work tabs.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const SERVERS = [
  { id: "one", label: "Server one", path: "", command: ["sh"] },
  { id: "two", label: "Server two", path: "", command: ["sh"] },
];

/** Labels of the selected server tab and of the active work tab. */
const selected = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => ({
    server: document.querySelector('#servertabs [role="tab"][aria-selected="true"]')?.textContent?.trim() ?? "",
    work: document.querySelector("#tabs .tab.active .tabmain")?.textContent?.trim() ?? "",
  }));

test("Ctrl+Tab inside the Servers drawer cycles server tabs; elsewhere it cycles work tabs", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"], servers: SERVERS });
  try {
    await openShell(c, "alpha");
    await openShell(c, "beta");
    await c.page.locator("#servers summary").click();
    for (const id of ["one", "two"]) {
      await c.page.locator("#servernew").selectOption(id);
      await c.page.getByRole("tab", { name: id === "one" ? /Server one/ : /Server two/ }).waitFor();
    }
    await c.page.locator("#servers .pane.focused .xterm").first().click();
    const workBefore = (await selected(c)).work;
    assert.match((await selected(c)).server, /Server two/, "the last started server is selected");
    await c.shot("servers-before-cycle");

    await c.page.keyboard.press("Control+Tab");
    await until("Ctrl+Tab to wrap to the first server tab", async () => /Server one/.test((await selected(c)).server));
    await c.page.keyboard.press("Control+Shift+Tab");
    await until("Ctrl+Shift+Tab to wrap back", async () => /Server two/.test((await selected(c)).server));
    await c.page.keyboard.press("Control+PageDown");
    await until("Ctrl+PageDown to cycle", async () => /Server one/.test((await selected(c)).server));
    await c.page.keyboard.press("Control+PageUp");
    await until("Ctrl+PageUp to cycle", async () => /Server two/.test((await selected(c)).server));
    assert.equal((await selected(c)).work, workBefore, "the work tabs did not move");

    // Focus in a work tab's terminal: the same key moves the work tabs and leaves the server tab alone.
    await c.page.locator(".tabview.active .pane.focused .xterm").first().click();
    const serverBefore = (await selected(c)).server;
    await c.page.keyboard.press("Control+Tab");
    await until("Ctrl+Tab to move to the next work tab", async () => (await selected(c)).work !== workBefore);
    assert.equal((await selected(c)).server, serverBefore, "the server tabs did not move");
  } finally {
    await c.close();
  }
});
