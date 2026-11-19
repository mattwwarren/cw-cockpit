// Naming a tab, and the new-line key (UX-CONVENTIONS.md "Tabs" and "Keyboard"). Closing one: tab-close.e2e.mjs.
//
// Acceptance criteria:
//  - Rename… in a tab's context menu, a double-click on the tab, or F2 on the focused tab edits its name.
//    Enter or leaving the field keeps the name, Esc keeps the old one, and clearing the name returns to
//    the automatic one.
//  - A tab's name survives a reload and stays when the tab gains a split.
//  - Shift+Enter sends a terminal the same bytes Alt+Enter does (ESC CR), once per press, and Alt+Enter
//    and a plain Enter are unchanged.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const tabLabel = (/** @type {Cockpit} */ c) => c.page.locator("#tabs .tab .tabmain > span:last-child").first();

/** Types a command into the focused terminal and presses Enter. */
async function run(/** @type {Cockpit} */ c, /** @type {string} */ command) {
  await focusTerminal(c.page);
  await c.page.keyboard.type(command);
  await c.page.keyboard.press("Enter");
}

test("a tab is renamed from its menu, by double-click and with F2, and keeps the name", async () => {
  // A plain login shell: the quick split needs one.
  const c = await launchCockpit({
    workspaceDirs: ["ws-a"],
    launchers: [{ id: "sh", label: "Shell", command: null }],
  });
  try {
    await openShell(c, "ws-a");
    const automatic = await tabLabel(c).textContent();
    const input = c.page.getByRole("textbox", { name: "Tab name" });

    await c.page.locator("#tabs .tab .tabmain").first().click({ button: "right" });
    await c.page.getByRole("menuitem", { name: "Rename…" }).click();
    await input.waitFor();
    await assertAccessible(c.page, "tab-rename");
    await c.shot("rename-editing");
    await input.fill("billing refactor");
    await input.press("Enter");
    assert.equal(await tabLabel(c).textContent(), "billing refactor");
    assert.ok(
      await c.page
        .locator("#tabs .tab .tabmain")
        .first()
        .evaluate((b) => b === document.activeElement),
      "focus returns to the tab",
    );
    await c.shot("rename-done");

    await c.page.keyboard.press("F2");
    await input.fill("never kept");
    await input.press("Escape");
    assert.equal(await tabLabel(c).textContent(), "billing refactor", "Esc keeps the old name");

    await c.page.locator("#tabs .tab .tabmain").first().dblclick();
    await input.fill("auth spike");
    await c.page.locator("#treelist").click(); // leaving the field keeps the text
    await input.waitFor({ state: "detached" });
    assert.equal(await tabLabel(c).textContent(), "auth spike");

    await c.page.keyboard.press("Control+Shift+D");
    await until("the split", async () => (await c.page.locator(".tabview.active .pane").count()) === 2);
    assert.equal(await tabLabel(c).textContent(), "auth spike", "a split does not replace the name");

    await c.page.reload();
    await until("the restored tab", async () => (await tabLabel(c).textContent()) === "auth spike");

    await c.page.locator("#tabs .tab .tabmain").first().focus();
    await c.page.keyboard.press("F2");
    await input.fill("   ");
    await input.press("Enter");
    assert.notEqual(await tabLabel(c).textContent(), "auth spike", "an empty name returns to the automatic one");
    assert.match((await tabLabel(c).textContent()) ?? "", new RegExp(`^${automatic}`));
  } finally {
    await c.close();
  }
});

test("Shift+Enter sends the terminal ESC CR once per press; Alt+Enter and Enter are unchanged", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a"] });
  try {
    await openShell(c, "ws-a");
    const out = join(c.root, "ws-a", "keys.txt");
    // Raw mode, so the bytes arrive untranslated; a press sent twice would push the closing "x" out.
    await run(c, `stty raw -echo; dd bs=1 count=6 2>/dev/null | od -An -tx1 > ${out}; stty sane`);
    await until("raw mode", () => c.tmux(["list-panes", "-a", "-F", "#{pane_current_command}"]).includes("dd"));
    await c.page.keyboard.press("Shift+Enter");
    await c.page.keyboard.press("Alt+Enter");
    await c.page.keyboard.press("Enter");
    await c.page.keyboard.type("x");
    await until("the bytes to be written", () => {
      try {
        return readFileSync(out, "utf8").trim() !== "";
      } catch {
        return false;
      }
    });
    assert.equal(readFileSync(out, "utf8").trim(), "1b 0d 1b 0d 0d 78");
  } finally {
    await c.close();
  }
});
