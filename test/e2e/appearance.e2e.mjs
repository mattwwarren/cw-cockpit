// The configured font and terminal text size (config.json `appearance`, UX-CONVENTIONS.md "Panes").
//
// Acceptance criteria:
//  - A font family set in the config is the one font of the app's monospace text and of every
//    terminal, with the bundled face behind it; a terminal text size sets the terminals' size.
//  - Both can be changed in the launcher editor's General item; on Save, open terminals take the new
//    font and size at once, without a reload. Clearing them brings back the defaults.
//  - A value the cockpit cannot use is explained on its field and nothing is saved.
//  - The General item with its new fields passes the axe scan.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** The family and size an open terminal measures its cell with, and the tree's family. */
const drawn = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => {
    const probe = document.querySelector(".tabview.active .xterm-char-measure-element");
    const tree = document.querySelector("#treelist .nname");
    const style = probe ? getComputedStyle(probe) : null;
    return {
      term: style?.fontFamily ?? "",
      size: style?.fontSize ?? "",
      tree: tree ? getComputedStyle(tree).fontFamily : "",
    };
  });

test("the configured font and terminal size apply everywhere, and change live from the editor", async () => {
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

    // The editor's General item shows the values; change them and save.
    await c.page.locator("#treeconfig").click();
    const dialog = c.page.getByRole("dialog", { name: "Launchers" });
    await dialog.locator(".ce-item-name", { hasText: "General" }).first().click();
    const font = dialog.getByLabel("Font", { exact: true });
    const size = dialog.getByLabel("Terminal text size", { exact: true });
    assert.equal(await font.inputValue(), "DejaVu Sans Mono");
    assert.equal(await size.inputValue(), "18");
    await assertAccessible(c.page, "appearance-fields", { within: "dialog[open]" });
    await c.shot("appearance-fields");

    // A size the cockpit cannot use is explained on its field, and Save stays off.
    await size.fill("40");
    await until("the size to be refused", async () => /from 10 to 28/.test((await dialog.textContent()) ?? ""));
    assert.equal(await dialog.getByRole("button", { name: "Save", exact: true }).isDisabled(), true);
    await c.shot("appearance-invalid");

    // Cleared: the defaults come back in the open terminal, without a reload.
    await font.fill("");
    await size.fill("");
    await until("Save to enable", async () => dialog.getByRole("button", { name: "Save", exact: true }).isEnabled());
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await until(
      "the cleared block to leave the file",
      () => !("appearance" in JSON.parse(readFileSync(c.configPath, "utf8"))),
    );
    await until("the defaults in the open terminal", async () => {
      const d = await drawn(c);
      return d.size === "15px" && /^"?Monaspace Neon"?,/.test(d.term) && /^"?Monaspace Neon"?,/.test(d.tree);
    });

    // Set again in the editor (still open after Save): applied live.
    await font.fill("DejaVu Sans Mono");
    await size.fill("13");
    await until("Save to enable", async () => dialog.getByRole("button", { name: "Save", exact: true }).isEnabled());
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await until(
      "the new values to be saved",
      () => JSON.parse(readFileSync(c.configPath, "utf8")).appearance?.fontSize === 13,
    );
    assert.deepEqual(JSON.parse(readFileSync(c.configPath, "utf8")).appearance, {
      fontFamily: "DejaVu Sans Mono",
      fontSize: 13,
    });
    await until("the new font and size in the open terminal", async () => {
      const d = await drawn(c);
      return d.size === "13px" && /^"?DejaVu Sans Mono"?,/.test(d.term);
    });
    await c.shot("changed-live");
  } finally {
    await c.close();
  }
});
