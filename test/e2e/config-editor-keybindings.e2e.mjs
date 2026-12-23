// Config editor: the keybindings block of config.json, shown read-only in General.
//
// Acceptance criteria:
//  - A config with a `keybindings` block opens with no "unsupported setting" banner. A collapsed
//    "Keyboard shortcuts" section opens with Enter and lists every shortcut with the keys in effect:
//    an override, a default, and "Not bound". It says how to change one: close the editor first.
//  - Editing another setting, Revert and Save leave the block on disk as it was; Discard leaves the file alone.
//  - An invalid keybinding is explained while the section is collapsed, naming the shortcut and platform.
//    "1 problem" moves focus to the section, its row shows the default, and nothing can be saved. With a
//    valid block "1 problem" goes to the field that has it, not to this section.
//  - The section passes axe and stays inside the window in light, dark and at 390 px.

import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import {
  button,
  configFile,
  dialog,
  field,
  focusedId,
  LAUNCHERS,
  launch,
  openEditor,
  option,
  reset,
  saved,
  saveEnabled,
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

const section = () =>
  dialog()
    .locator("details.ce-advanced")
    .filter({ has: c.page.locator(".ce-keys") });
const summary = () => section().locator("> summary");
const row = (/** @type {string} */ id) =>
  section()
    .locator(".ce-keys > div")
    .filter({ has: c.page.getByText(id, { exact: true }) });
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

test("the section lists the keys in effect and says how to change one", async () => {
  await openWith(OVERRIDES);
  assert.equal(await dialog().locator(".ce-banner").isVisible(), false, "keybindings is a supported setting");
  assert.equal(await textOf(summary()), "Keyboard shortcuts");
  assert.equal(await isOpen(), false, "collapsed");
  await summary().focus();
  await c.page.keyboard.press("Enter");
  await row("new-note").waitFor();
  assert.equal(await textOf(row("new-note").locator("dt")), "New Scratch Note new-note");
  assert.equal(await textOf(row("new-note").locator("dd")), "Ctrl+Alt+K", "the override");
  assert.equal(await textOf(row("new-tab").locator("dd")), "Ctrl+Shift+T", "a default");
  assert.equal(await textOf(row("close-tab").locator("dd")), "Not bound", "null unbinds");
  assert.match(await textOf(section().locator(".ce-hint")), /close this editor, edit keybindings in config\.json/);
  assert.match(await textOf(section().locator(".ce-hint")), /such as Quit and Zoom apply after a restart\.$/);
  assert.equal(await section().locator("input, select, button").count(), 0, "read-only");
  await c.shot("keybindings-open");
  await scan("General, Keyboard shortcuts open");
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

test("an invalid keybinding is explained, reachable from the footer, and blocks Save", async () => {
  await openWith({ "new-tab": { linux: "Control+C" } });
  const problem = dialog().locator(".ce-error");
  await problem.waitFor();
  assert.match(await textOf(problem), /^keybindings\.new-tab\.linux: "Control\+C" is a protected terminal key/);
  assert.equal(await isOpen(), false, "in view although the section is collapsed");
  await button("1 problem").click();
  assert.equal(await summary().evaluate((s) => s === document.activeElement), true, "focus is on the section");
  const described = await summary().getAttribute("aria-describedby");
  assert.match(await textOf(dialog().locator(`[id="${described}"]`)), /protected terminal key/);
  await c.shot("keybindings-invalid");
  await scan("General, invalid keybinding");
  await c.page.keyboard.press("Enter");
  assert.equal(await textOf(row("new-tab").locator("dd")), "Ctrl+Shift+T", "the default is in effect");

  // An unedited or unchecked document cannot be saved anyway: edit, and wait for the verdict.
  await field("Theme").selectOption("dark");
  await until("the edit to count", unsaved);
  await until("the check to finish", async () => (await textOf(dialog().locator(".ce-status"))) === "1 problem");
  assert.equal(await button("Save").isDisabled(), true);
});

test("the section fits in light, dark and at phone width", async () => {
  await openWith(OVERRIDES);
  await summary().click();
  // An earlier test saved Theme=light, and the page keeps that explicit choice, which beats the
  // emulated scheme (tokens.css). Back to "system" (no attribute) so the dark passes are dark.
  await c.page.evaluate(() => delete document.documentElement.dataset.theme);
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
      if (!(await summary().isVisible())) await option(/General/).click(); // stacked: the list comes first
      await summary().scrollIntoViewIfNeeded();
      await row("previous-tab-alt").scrollIntoViewIfNeeded();
      const overflow = await dialog()
        .locator(".ce-detail-body")
        .evaluate((body) => body.scrollWidth - body.clientWidth);
      assert.ok(overflow <= 0, `${name}: nothing is cut off sideways`);
      backgrounds[name] = await dialog().evaluate((d) => getComputedStyle(d).backgroundColor);
      if (colorScheme === "dark") {
        const light = backgrounds[name.replace("dark", "light")];
        assert.notEqual(backgrounds[name], light, `${name}: renders dark, not the light palette again`);
      }
      await c.shot(`keybindings-${name}`);
      await scan(`General, Keyboard shortcuts (${name})`);
    }
  } finally {
    await c.page.emulateMedia({ colorScheme: null });
    await c.page.setViewportSize({ width: 1280, height: 800 });
  }
});
