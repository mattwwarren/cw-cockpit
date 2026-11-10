// Config editor: a list of launchers (or server commands) beside a short form for the selected one.
//
// Acceptance criteria:
//  - The gear (and Edit Launchers) opens a dialog named "Launchers" with a list: a General item
//    first, then every launcher showing its name and program; the default launcher is starred and
//    says "default". Focus lands on the selected item and returns to the gear when the dialog closes.
//  - The list is a listbox with a roving tabindex: Up/Down move the selection, Alt+Up/Down reorder.
//    Selecting an item shows only that item's fields: Name, Program and one Arguments field (or
//    Login shell), and a live "Will run:" line. ID and environment variables sit under Advanced.
//  - Arguments can be pasted as one string: whitespace separates arguments, quotes keep spaces
//    inside an argument, and backslash escapes the next character. The editor never runs a shell.
//    The preview and saved JSON preserve the resulting argv; unfinished quotes block Save.
//  - A launcher may keep a {{name}} placeholder in an argument; its value is requested on launch.
//  - Editing marks the title "Unsaved changes" and enables Save once the server has validated it.
//    Revert returns to the saved state. An empty program is a field error under the field, the
//    footer counts "1 problem" and Save is disabled.
//  - Save writes config.json, keeps the dialog open and tells the rest of the app (the tree menu
//    shows the new name). Typing while a save is in flight stays unsaved.
//  - Add (blank or a preset), Duplicate and Remove work from the list header; removing asks first,
//    cannot remove the last launcher, and removing the default says which launcher is now default.
//    "Make default" in an item's heading moves the star.
//  - Esc or Close with unsaved changes asks "Discard changes?"; Keep editing leaves everything as is.
//    A missing config file opens clean (nothing to discard).
//  - At 600 px the list and the form stack: pick an item to see its form, Back returns to the list.
//  - Server commands use the same editor with a project directory and no login shell.
//  - axe finds nothing in the list view, with Advanced open and with a field error showing.
//
// Every test starts from the same two config files and a closed editor (beforeEach), so the tests
// do not depend on each other's saved state or on their order.

import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import {
  button,
  dialog,
  field,
  focusedId,
  focusedText,
  launch,
  names,
  openEditor,
  option,
  reset,
  saved,
  savedIds,
  saveEnabled,
  textOf,
} from "./config-editor-kit.mjs";
import { until } from "./flows.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

test("the gear opens the list with the default starred and focus on the selected item", async () => {
  await openEditor();
  assert.deepEqual(await names(), ["General", "Shell", "Alternate", "Login"]);
  const shell = option(/Shell/);
  assert.match(await textOf(shell), /default/);
  assert.match(await textOf(shell), /sh/);
  assert.doesNotMatch(await textOf(option(/Alternate/)), /default/);
  assert.match(await textOf(option(/Login/)), /login shell/);
  assert.equal(await shell.getAttribute("aria-selected"), "true");
  assert.equal(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "option");
  assert.match(await focusedText(), /Shell/);
  assert.equal(await button("Save").isDisabled(), true, "nothing to save yet");
  // Results are announced from a hidden status region; the visible line changes too often to be one.
  assert.equal(await dialog().locator(".ce-status").getAttribute("role"), null);
  assert.equal(await dialog().locator(".ce-foot [role=status]").getAttribute("role"), "status");
  await c.shot("list");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
});

test("arrow keys move the selection through a roving tabindex and the form follows", async () => {
  await openEditor();
  await c.page.keyboard.press("ArrowDown");
  assert.equal(await option(/Alternate/).getAttribute("aria-selected"), "true");
  assert.equal(await option(/Alternate/).getAttribute("tabindex"), "0");
  assert.equal(await option(/Shell/).getAttribute("tabindex"), "-1");
  assert.equal(await field("Name").inputValue(), "Alternate");
  assert.equal(await field("Program").inputValue(), "sh");
  assert.equal(await field("Arguments").inputValue(), "-c true");
  assert.match(await textOf(dialog().locator(".ce-willrun")), /Will run:\s*sh -c true/);
  await c.shot("detail");
  // The list is one Tab stop: Tab leaves it instead of walking the other options.
  await c.page.keyboard.press("Tab");
  assert.notEqual(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "option");
});

test("a long argument string updates Will run at once; Revert restores the saved arguments", async () => {
  await openEditor();
  await option(/Alternate/).click();
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), false);
  await field("Name").fill("Alternate shell");
  assert.match(await textOf(dialog().locator(".ce-dirty")), /Unsaved changes/);
  await until("Save to enable", saveEnabled);
  const args = field("Arguments");
  await args.focus();
  await c.page.keyboard.press("Control+A");
  await c.page.keyboard.type("-c true --append 'two words' --flag=hello --one --two --three --four --five --six");
  assert.equal(await button("Add argument").count(), 0, "arguments use one field instead of an expanding row list");
  assert.match(
    await textOf(dialog().locator(".ce-willrun")),
    /sh -c true --append 'two words' --flag=hello --one --two --three --four --five --six/,
  );
  await c.shot("arguments");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await button("Revert").click();
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), false);
  assert.equal(await field("Name").inputValue(), "Alternate");
  assert.equal(await field("Arguments").inputValue(), "-c true");
  assert.equal(await button("Save").isDisabled(), true);
  assert.match(await focusedText(), /Alternate/, "Revert disables itself, so focus moves to the selected item");
});

test("quoted and escaped argument text saves as individual argv values", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Arguments").fill("-c true --append \"two words\" '' escaped\\ value");
  assert.match(await textOf(dialog().locator(".ce-willrun")), /sh -c true --append 'two words' '' 'escaped value'/);
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until(
    "the argument array to persist",
    () =>
      JSON.stringify(saved().launchers[1].command) ===
      JSON.stringify(["sh", "-c", "true", "--append", "two words", "", "escaped value"]),
  );
  assert.deepEqual(saved().launchers[1].command, ["sh", "-c", "true", "--append", "two words", "", "escaped value"]);
});

test("launcher argument templates remain visible in the preview and save unchanged", async () => {
  await openEditor();
  await option(/Alternate/).click();
  const args = field("Arguments");
  assert.match(await args.getAttribute("aria-describedby"), /.+/);
  await args.fill("--client={{client}}");
  assert.match(await textOf(dialog().locator(".ce-willrun")), /--client=\{\{client\}\}/);
  assert.match(await textOf(args.locator("xpath=..").locator(".ce-hint")), /ask for a value when launching/);
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("the template argument to persist", () => saved().launchers[1]?.command?.[1] === "--client={{client}}");
  assert.deepEqual(saved().launchers[1]?.command, ["sh", "--client={{client}}"]);
});

test("unfinished argument quotes show a field error and block Save", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Arguments").fill('--append "two words');
  const input = field("Arguments");
  await dialog().locator(".ce-error", { hasText: "Close the double quote" }).waitFor();
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  assert.equal(await button("Save").isDisabled(), true);
  await c.shot("argument-error");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await input.fill('--append "two words"');
  await until("the quote error to clear", async () => (await dialog().locator(".ce-error").count()) === 0);
});

test("an empty program is an error under the field, counted in the footer, and blocks Save", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Program").fill("");
  const message = dialog().locator(".ce-error", { hasText: "Enter the program to run." });
  await message.waitFor();
  assert.equal(await field("Program").getAttribute("aria-invalid"), "true");
  const describedBy = (await field("Program").getAttribute("aria-describedby")) ?? "";
  const described = await c.page.evaluate(
    (ids) => ids.split(" ").map((id) => document.getElementById(id)?.textContent ?? ""),
    describedBy,
  );
  assert.ok(
    described.some((text) => text.includes("Enter the program to run.")),
    `aria-describedby covers the error, got ${JSON.stringify(described)}`,
  );
  assert.match(await textOf(dialog().locator(".ce-problems")), /1 problem$/);
  assert.equal(await button("Save").isDisabled(), true);
  assert.match(await textOf(option(/Alternate/)), /Problem/, "the list flags the item");
  assert.equal(
    await textOf(dialog().locator(".ce-foot [role=status]")),
    "1 problem",
    "the result is announced once, not 'Checking…'",
  );
  await c.shot("error");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await field("Program").fill("sh");
  await until("the error to clear", async () => (await dialog().locator(".ce-error").count()) === 0);
});

test("a bad environment variable name is tied to its inputs and blocks Save", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await dialog().locator("summary", { hasText: "Advanced" }).click();
  await button("Add variable").click();
  await field("Variable 1 name").fill("1BAD");
  const message = dialog().locator(".ce-error", { hasText: "not a valid variable name" });
  await message.waitFor();
  for (const label of ["Variable 1 name", "Variable 1 value"]) {
    assert.equal(await field(label).getAttribute("aria-invalid"), "true", label);
    const describedBy = (await field(label).getAttribute("aria-describedby")) ?? "";
    const text = await c.page.evaluate((id) => document.getElementById(id)?.textContent ?? "", describedBy);
    assert.match(text, /not a valid variable name/, label);
  }
  assert.equal(await button("Save").isDisabled(), true);
  await field("Variable 1 name").fill("GOOD");
  await until("the error to clear", async () => (await dialog().locator(".ce-error").count()) === 0);
  assert.equal(await field("Variable 1 name").getAttribute("aria-invalid"), null);
});

test("Advanced holds the ID and environment variables; Save writes the file and the tree menu shows it", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Name").fill("Alt (renamed)");
  await dialog().locator("summary", { hasText: "Advanced" }).click();
  assert.equal(await field("ID").inputValue(), "alt");
  await button("Add variable").click();
  await field("Variable 1 name").fill("FOO");
  await field("Variable 1 value").fill("bar baz");
  await c.shot("advanced");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("config.json to change", () => saved().launchers[1].label === "Alt (renamed)");
  assert.deepEqual(saved().launchers[1], {
    id: "alt",
    label: "Alt (renamed)",
    command: ["sh", "-c", "true"],
    env: { FOO: "bar baz" },
  });
  assert.equal(await dialog().isVisible(), true, "saving keeps the editor open");
  await until("the title to settle", async () => !(await dialog().locator(".ce-dirty").isVisible()));
  assert.equal(await button("Save").isDisabled(), true);
  assert.match(await textOf(dialog().locator(".ce-status")), /Saved/);
  await button("Close").click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "treeconfig");
  // The rest of the app heard about it: the launcher menu lists the new name.
  await c.page.locator("#treelist .noderow .more").first().click();
  await c.page.locator("#menu").getByText("Alt (renamed)").waitFor();
  await c.page.keyboard.press("Escape");
});

test("typing while a save is in flight stays unsaved and is saved by the next Save", async () => {
  await openEditor();
  await field("Name").fill("One");
  await until("Save to enable", saveEnabled);
  // Hold the save request so there is time to type while it runs.
  await c.page.route(
    (url) => url.pathname === "/api/config",
    async (route) => {
      if (route.request().method() === "POST") await new Promise((resolve) => setTimeout(resolve, 1500));
      await route.continue();
    },
  );
  try {
    await button("Save").click();
    await until("the save to be in flight", () => dialog().locator(".ce-status[data-validity='saving']").isVisible());
    await field("Name").fill("Two");
    await until("the first save to land", () => saved().launchers[0].label === "One");
    await until(
      "the in-flight save to finish",
      async () => !(await dialog().locator(".ce-status[data-validity='saving']").count()),
    );
    assert.equal(await dialog().locator(".ce-dirty").isVisible(), true, "the newer text was never written");
    assert.equal(saved().launchers[0].label, "One");
    await until("Save to enable", saveEnabled);
    await button("Save").click();
    await until("the second save to land", () => saved().launchers[0].label === "Two");
  } finally {
    await c.page.unroute((url) => url.pathname === "/api/config");
  }
});

test("Alt+Down reorders the list and Save persists the order; Move up undoes it", async () => {
  await openEditor();
  await option(/Shell/).click();
  await c.page.keyboard.press("Alt+ArrowDown");
  assert.deepEqual(await names(), ["General", "Alternate", "Shell", "Login"]);
  assert.match(await focusedText(), /Shell/, "focus stays on the moved item");
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("the order to persist", () => savedIds().join() === "alt,sh,login");
  await button("Move up").click();
  assert.deepEqual(await names(), ["General", "Shell", "Alternate", "Login"]);
  await button("Revert").click();
  assert.deepEqual(await names(), ["General", "Alternate", "Shell", "Login"]);
});

test("General holds the root and the default launcher; the star follows the selection", async () => {
  await openEditor();
  await option("General").click();
  assert.equal(await field("Workspace root").inputValue(), c.root);
  assert.equal(await field("Default launcher").inputValue(), "sh");
  await field("Default launcher").selectOption("login");
  assert.match(await textOf(option(/Login/)), /default/);
  assert.doesNotMatch(await textOf(option(/Shell/)), /default/);
  await button("Revert").click();
  assert.match(await textOf(option(/Shell/)), /default/);
});

test("Make default in an item's heading moves the star and is saved", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await button("Make default").click();
  assert.equal(await button("Make default").count(), 0);
  assert.match(await textOf(dialog().locator(".ce-detail-head")), /Default/);
  assert.match(await textOf(option(/Alternate/)), /default/);
  assert.doesNotMatch(await textOf(option(/Shell/)), /default/);
  assert.equal(await focusedText(), "Alternate", "focus lands on the heading, not on a vanished button");
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("the default to persist", () => saved().default === "alt");
});
