// The configured font and terminal text size (config.json `appearance`, UX-CONVENTIONS.md "Panes").
//
// Acceptance criteria:
//  - A font family set in the config is the font of the app's monospace text and of every terminal,
//    with the bundled face behind it; a terminal text size sets the terminals' size.
//  - Both can be changed in the launcher editor's General item; on Save, open terminals take the new
//    font and size at once and refit, without a reload, background tabs included. Clearing them
//    brings back the defaults.
//  - A value the cockpit cannot use is explained on its own field and nothing is saved.
//  - The General item with its new fields passes the axe scan.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** Which terminal is active (its pane label), the family, size and rows it draws with, and the tree's family. */
const drawn = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const probe = document.querySelector(".tabview.active .xterm-char-measure-element");
    const tree = document.querySelector("#treelist .nname");
    const style = probe ? getComputedStyle(probe) : null;
    return {
      pane: document.querySelector(".tabview.active .pane")?.getAttribute("aria-label") ?? "",
      term: style?.fontFamily ?? "",
      size: style?.fontSize ?? "",
      rows: document.querySelectorAll(".tabview.active .xterm-rows > div").length,
      tree: tree ? getComputedStyle(tree).fontFamily : "",
    };
  });

/** Opens the launcher editor on its General item; returns its Save button and the two fields. */
async function general(/** @type {Cockpit} */ c) {
  await c.page.locator("#treeconfig").click();
  const dialog = c.page.getByRole("dialog", { name: "Launchers" });
  await dialog.locator(".ce-item-name", { hasText: "General" }).first().click();
  return {
    save: dialog.getByRole("button", { name: "Save", exact: true }),
    close: dialog.getByRole("button", { name: "Close", exact: true }),
    font: dialog.getByLabel("Font", { exact: true }),
    size: dialog.getByLabel("Terminal text size", { exact: true }),
  };
}

/** The error text shown on a field (its own error list), once the field is marked invalid. */
async function fieldError(/** @type {import("playwright-core").Locator} */ input) {
  await until("the field to be marked invalid", async () => (await input.getAttribute("aria-invalid")) === "true");
  const id = await input.getAttribute("id");
  return (await input.page().locator(`#${id}-errors`).textContent()) ?? "";
}

test("a configured font and size reach the tree and every terminal", async () => {
  const c = await launchCockpit({
    workspaceDirs: ["alpha"],
    appearance: { fontFamily: "DejaVu Sans Mono", fontSize: 18 },
  });
  try {
    await openShell(c, "alpha");
    await until("the configured font and size", async () => {
      const d = await drawn(c);
      return (
        d.size === "18px" &&
        /^"?DejaVu Sans Mono"?, "?Monaspace Neon"?/.test(d.term) &&
        /^"?DejaVu Sans Mono"?,/.test(d.tree)
      );
    });
    await c.shot("configured-font");
    const { font, size } = await general(c);
    assert.equal(await font.inputValue(), "DejaVu Sans Mono");
    assert.equal(await size.inputValue(), "18");
    await assertAccessible(c.page, "appearance-fields", { within: "dialog[open]" });
    await c.shot("appearance-fields");
  } finally {
    await c.close();
  }
});

test("a value the cockpit cannot use is explained on its own field, and nothing is saved", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], appearance: { fontSize: 18 } });
  try {
    const before = readFileSync(c.configPath, "utf8");
    const { save, font, size } = await general(c);
    await font.fill('Evil"; }');
    assert.match(await fieldError(font), /^Use the font's plain name/);
    await size.fill("40");
    assert.match(await fieldError(size), /^A whole number of pixels from 10 to 28/);
    assert.equal(await save.isDisabled(), true);
    await c.page.keyboard.press("Control+s"); // the other way to save
    await new Promise((resolve) => setTimeout(resolve, 500)); // a save that must not happen
    assert.equal(readFileSync(c.configPath, "utf8"), before, "the file is untouched");
    await c.shot("appearance-invalid");
  } finally {
    await c.close();
  }
});

test("saved changes apply at once to open terminals, background tabs included; clearing restores the defaults", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
  try {
    await openShell(c, "alpha");
    await until("alpha at the defaults", async () => (await drawn(c)).size === "15px");
    const alphaBefore = await drawn(c);
    await openShell(c, "beta"); // alpha's terminal is now in a background tab
    await until("beta at the defaults", async () => (await drawn(c)).pane.endsWith("beta"));
    const rowsBefore = (await drawn(c)).rows;

    const editor = await general(c);
    await editor.font.fill("DejaVu Sans Mono");
    await editor.size.fill("12");
    await until("Save to enable", () => editor.save.isEnabled());
    await editor.save.click();
    await until(
      "the values to be saved",
      () => JSON.parse(readFileSync(c.configPath, "utf8")).appearance?.fontSize === 12,
    );
    await until("the open terminal to take them and refit", async () => {
      const d = await drawn(c);
      return d.size === "12px" && /^"?DejaVu Sans Mono"?,/.test(d.term) && d.rows > rowsBefore;
    });
    await c.shot("changed-live");

    // The background tab's terminal took them too, with no reload, and refit when shown.
    await editor.close.click();
    await c.page.keyboard.press("Control+1");
    await until("alpha's tab to be the active one", async () => (await drawn(c)).pane === alphaBefore.pane);
    await until("the background terminal to have them", async () => {
      const d = await drawn(c);
      return d.size === "12px" && /^"?DejaVu Sans Mono"?,/.test(d.term) && d.rows > alphaBefore.rows;
    });

    // Another font replaces the first; it never stacks behind the new one.
    const other = await general(c);
    await other.font.fill("Liberation Mono");
    await until("Save to enable", () => other.save.isEnabled());
    await other.save.click();
    await until("the second font", async () => /^"?Liberation Mono"?, "?Monaspace Neon"?/.test((await drawn(c)).term));
    assert.doesNotMatch(
      (await drawn(c)).term,
      /DejaVu Sans Mono"?, "?Monaspace/,
      "the first font is gone from the stack",
    );
    await other.close.click();

    // Cleared: the defaults come back.
    const again = await general(c);
    await again.font.fill("");
    await again.size.fill("");
    await until("Save to enable", () => again.save.isEnabled());
    await again.save.click();
    await until("the block to leave the file", () => !("appearance" in JSON.parse(readFileSync(c.configPath, "utf8"))));
    await until("the defaults again", async () => {
      const d = await drawn(c);
      return d.size === "15px" && /^"?Monaspace Neon"?,/.test(d.term) && /^"?Monaspace Neon"?,/.test(d.tree);
    });
  } finally {
    await c.close();
  }
});
