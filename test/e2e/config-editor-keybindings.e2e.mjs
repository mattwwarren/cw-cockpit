// Config editor: the keybindings block of config.json, in General > Keyboard shortcuts. Recording a key is
// in keybindings-capture.e2e.mjs.
//
// Acceptance criteria:
//  - A config with a `keybindings` block opens with no "unsupported setting" banner. A collapsed
//    "Keyboard shortcuts" section opens with Enter and has one row per shortcut, under its menu, each with
//    a name of its own and its keys: an override, a default, or "Not bound".
//  - Editing another setting, Revert and Save leave the block on disk as it was; Discard leaves the file alone.
//  - A hand-edited mistake opens the section and shows on its row with the value as written. "1 problem" moves
//    focus to it and nothing can be saved. A problem of the other platform's keys says which platform. An
//    unknown id, or a block that is not an object, can be removed. With a valid block "1 problem" goes to the
//    field that has it, not to this section.
//  - The rows, a recording and a clash pass axe and stay inside the window in light, dark and at 390 px.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { SHORTCUT_IDS } from "../../public/lib/shortcut-ids.js";
import { assertAccessible } from "./axe.mjs";
import {
  button,
  captureButton,
  configFile,
  dialog,
  field,
  focusedId,
  LAUNCHERS,
  launch,
  openEditor,
  openShortcuts,
  option,
  reset,
  saved,
  saveEnabled,
  shortcutRow,
  textOf,
} from "./config-editor-kit.mjs";
import { until } from "./flows.mjs";

const OVERRIDES = { "new-note": { linux: "Control+Alt+K" }, "close-tab": null };

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

const section = () => dialog().locator("details.ce-keybindings-section");
const summary = () => section().locator("> summary");
const focused = (/** @type {import("playwright-core").Locator} */ locator) =>
  locator.evaluate((element) => element === document.activeElement);
const isOpen = () => section().evaluate((d) => d instanceof HTMLDetailsElement && d.open);
const unsaved = () => dialog().locator(".ce-dirty").isVisible();
const onDisk = () => readFileSync(configFile("config.json"), "utf8");
const scan = (/** @type {string} */ label) => assertAccessible(c.page, label, { within: "dialog[open]" });

/** Writes config.json with this block and opens the editor on General. */
async function openWith(/** @type {unknown} */ keybindings) {
  writeFileSync(
    configFile("config.json"),
    JSON.stringify({ root: c.root, default: "sh", launchers: LAUNCHERS, keybindings }),
  );
  await openEditor();
  await option(/General/).click();
  await summary().waitFor();
}

test("the section has a row per shortcut, by menu, with the keys of the file", async () => {
  await openWith(OVERRIDES);
  assert.equal(await dialog().locator(".ce-banner").isVisible(), false, "keybindings is a supported setting");
  assert.equal(await textOf(summary()), "Keyboard shortcuts");
  assert.equal(await isOpen(), false, "collapsed");
  await summary().focus();
  await c.page.keyboard.press("Enter");
  await shortcutRow("new-note").waitFor();
  const ids = await section()
    .locator(".ce-key")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("data-id")));
  assert.deepEqual([...ids].sort(), [...SHORTCUT_IDS].sort());
  const names = await section().locator(".ce-key-name").allTextContents();
  assert.equal(new Set(names.map((name, i) => name.replace(ids[i] ?? "", ""))).size, ids.length, "distinct names");
  for (const menu of ["File", "Edit", "View", "Terminal", "Window", "Help"]) {
    assert.equal(await section().getByRole("region", { name: menu, exact: true }).count(), 1, menu);
  }
  assert.equal(await textOf(shortcutRow("new-note").locator(".ce-key-name")), "New Scratch Note new-note");
  assert.equal(await textOf(captureButton("new-note")), "Ctrl+Alt+K", "the override");
  assert.equal(await textOf(captureButton("new-tab")), "Ctrl+Shift+T", "a default");
  assert.equal(await textOf(captureButton("close-tab")), "Not bound", "null unbinds");
  assert.match(await textOf(shortcutRow("goto-tab-1").locator(".ce-key-name")), /^Go to Tab 1 /);
  assert.equal(await textOf(captureButton("goto-tab-1")), "Ctrl+1");
  await section().getByRole("button", { name: "Ctrl+Alt+K, change shortcut for New Scratch Note" }).waitFor();
});

test("editing another setting keeps the section open; Revert and Save keep the block on disk", async () => {
  await openWith(OVERRIDES);
  await summary().click();
  await field("Theme").selectOption("dark");
  await until("the edit to count", unsaved);
  await button("Revert").click();
  await until("Revert to undo it", async () => !(await unsaved()));
  assert.equal(await isOpen(), true, "Revert rebuilds the form; the section stays as it was");
  await field("Theme").selectOption("light");
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("the save to land", () => saved().appearance?.theme === "light");
  assert.deepEqual(saved().keybindings, OVERRIDES);
});

test("a problem in a later field is still where the footer goes when the keybindings are fine", async () => {
  await openWith(OVERRIDES);
  await dialog().locator("summary", { hasText: "Advanced" }).click();
  await field("cw scheduler tick (seconds)").fill("0");
  await button("1 problem").click();
  assert.equal(await focusedId(), await field("cw scheduler tick (seconds)").getAttribute("id"));
});

test("Discard leaves the file as it was", async () => {
  await openWith(OVERRIDES);
  const before = onDisk();
  await field("Theme").selectOption("dark");
  await until("the edit to count", unsaved);
  await button("Close").click();
  const ask = c.page.getByRole("dialog", { name: "Discard changes?" });
  await ask.getByRole("button", { name: "Discard", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(onDisk(), before);
});

test("a hand-edited mistake opens the section, is explained on its row, and blocks Save", async () => {
  await openWith({ "new-tab": { linux: "Control+C" } });
  await dialog().locator(".ce-error").waitFor();
  assert.equal(await isOpen(), true, "never hidden");
  assert.match(await textOf(shortcutRow("new-tab").locator(".ce-error")), /^"Control\+C" is a protected terminal key/);
  assert.equal(await textOf(captureButton("new-tab")), "Ctrl+C", "what the file says");
  assert.equal(await textOf(summary()), "Keyboard shortcuts1 problem");
  await button("1 problem").click();
  assert.equal(await focused(captureButton("new-tab")), true, "focus is on the row");
  await field("Theme").selectOption("dark");
  await until("the edit to count", unsaved);
  assert.equal(await saveEnabled(), false);
});

test("a problem of the other platform's keys names it; Reset leaves it alone", async () => {
  await openWith({ "new-tab": { linux: "Control+Alt+K", mac: "Command+Shift+N" } });
  const errors = (/** @type {string} */ id) => shortcutRow(id).locator(".ce-error").allTextContents();
  const clash = ['macOS: "Command+Shift+N" is already used by New Scratch Note'];
  await shortcutRow("new-tab").locator(".ce-error").waitFor();
  assert.deepEqual(await errors("new-tab"), clash);
  assert.deepEqual(await errors("new-note"), ['macOS: New Tab also uses "Command+Shift+N"']);
  await button("Reset New Tab").click();
  assert.equal(await textOf(captureButton("new-tab")), "Ctrl+Shift+T");
  assert.deepEqual(await errors("new-tab"), clash);
});

test("an unknown id and a block that is not an object can be removed", async () => {
  await openWith({ nope: null, gone: {}, "close-tab": null });
  const remove = button("Remove nope");
  await remove.waitFor();
  assert.deepEqual(await section().locator(".ce-key-stray .ce-error").allTextContents(), [
    'Unknown shortcut id "nope"',
    'Unknown shortcut id "gone"',
  ]);
  await button("2 problems").click();
  assert.equal(await focused(remove), true);
  await c.page.keyboard.press("Enter");
  assert.equal(await focused(button("Remove gone")), true, "on to the next one");
  const said = () => textOf(dialog().locator(".ce-keybindings [role=status]"));
  assert.equal(await said(), "Removed nope. 1 problem left. Save is blocked.");
  assert.equal(await saveEnabled(), false);
  assert.equal(await focused(button("Remove gone")), true, "the check that came back left focus alone");
  await c.page.keyboard.press("Enter");
  assert.equal(await focused(summary()), true);
  assert.equal(await said(), "Removed gone.");
  assert.equal(await saveEnabled(), true);
  await button("Save").click();
  await until("the save to land", () => !("nope" in saved().keybindings));
  assert.deepEqual(saved().keybindings, { "close-tab": null });
  await button("Close").click();

  await openWith("Control+K");
  await button("Remove invalid keybindings block").click();
  assert.equal(await dialog().locator(".ce-error").count(), 0);
  assert.equal(await said(), "Removed the invalid keybindings block.");
  assert.equal(await saveEnabled(), true);
});

test("the rows, a recording and a clash fit in light, dark and at phone width", async () => {
  await openWith(OVERRIDES);
  await openShortcuts();
  // An earlier test saved Theme=light, and the page keeps that explicit choice, which beats the
  // emulated scheme (tokens.css). Back to "system" (no attribute) so the dark passes are dark.
  await c.page.evaluate(() => delete document.documentElement.dataset.theme);
  const general = option(/General/);
  /** @type {Record<string, () => Promise<unknown>>} */
  const states = {
    table: async () => {},
    capture: async () => {
      await captureButton("new-tab").click();
      await shortcutRow("new-tab").getByText("Press a key. Esc cancels.").waitFor();
    },
    clash: async () => {
      await c.page.keyboard.press("Control+Alt+K"); // ends the recording above with the new note's key
      await shortcutRow("new-note").locator(".ce-error").waitFor();
      await saveEnabled(); // the footer's count
    },
  };
  /** @type {Record<string, string>} */
  const backgrounds = {};
  try {
    for (const [name, colorScheme, width] of /** @type {const} */ ([
      ["light", "light", 1280],
      ["dark", "dark", 1280],
      ["phone-light", "light", 390],
      ["phone-dark", "dark", 390],
    ])) {
      await c.page.emulateMedia({ colorScheme });
      await c.page.setViewportSize({ width, height: 844 });
      if (await general.isVisible()) await general.click(); // stacked: the list comes first
      for (const [state, enter] of Object.entries(states)) {
        await summary().scrollIntoViewIfNeeded();
        await enter();
        const overflow = await dialog()
          .locator(".ce-detail-body")
          .evaluate((body) => body.scrollWidth - body.clientWidth);
        assert.ok(overflow <= 0, `${name}, ${state}: nothing is cut off sideways`);
        const outer = await dialog().evaluate((d) => d.scrollHeight - d.clientHeight);
        assert.ok(outer <= 0, `${name}, ${state}: only the form scrolls, not the dialog around it`);
        backgrounds[name] = await dialog().evaluate((d) => getComputedStyle(d).backgroundColor);
        if (colorScheme === "dark") {
          const light = backgrounds[name.replace("dark", "light")];
          assert.notEqual(backgrounds[name], light, `${name}: renders dark, not the light palette again`);
        }
        await c.shot(`keybindings-${state}-${name}`);
        await scan(`General, Keyboard shortcuts, ${state} (${name})`);
      }
      await button("Reset New Tab").click();
      await saveEnabled();
    }
  } finally {
    await c.page.emulateMedia({ colorScheme: null });
    await c.page.setViewportSize({ width: 1280, height: 800 });
  }
});
