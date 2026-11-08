// Config editor: a list of launchers (or server commands) beside a short form for the selected one.
//
// Acceptance criteria:
//  - The gear (and Edit Launchers) opens a dialog named "Launchers" with a list: a General item
//    first, then every launcher showing its name and program; the default launcher is starred and
//    says "default". Focus lands on the selected item and returns to the gear when the dialog closes.
//  - The list is a listbox with a roving tabindex: Up/Down move the selection, Alt+Up/Down reorder.
//    Selecting an item shows only that item's fields: Name, Program and Arguments (or Login shell),
//    and a live "Will run:" line. ID and environment variables sit under Advanced.
//  - Editing marks the title "Unsaved changes" and enables Save once the server has validated it.
//    Revert returns to the saved state. An empty program is a field error under the field, the
//    footer counts "1 problem" and Save is disabled.
//  - Save writes config.json, keeps the dialog open and tells the rest of the app (the tree menu
//    shows the new name).
//  - Add (blank or a preset), Duplicate and Remove work from the list header; removing asks first,
//    cannot remove the last launcher, and removing the default says which launcher is now default.
//  - Esc or Close with unsaved changes asks "Discard changes?"; Keep editing leaves everything as is.
//  - At 600 px the list and the form stack: pick an item to see its form, Back returns to the list.
//  - Server commands use the same editor with a project directory and no login shell.
//  - axe finds nothing in the list view, with Advanced open and with a field error showing.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */
/** @typedef {string | RegExp} Name */

const LAUNCHERS = [
  { id: "sh", label: "Shell", command: ["sh"] },
  { id: "alt", label: "Alternate", command: ["sh", "-c", "true"] },
  { id: "login", label: "Login", command: null },
];

/** @type {Cockpit} */
let c;
before(async () => {
  c = await launchCockpit({
    launchers: LAUNCHERS,
    servers: [{ id: "dev", label: "Dev", path: "", command: ["sleep", "1"] }],
  });
});
after(async () => {
  await c?.close();
});

const configDir = () => dirname(c.root);
const saved = () => JSON.parse(readFileSync(join(configDir(), "config.json"), "utf8"));
const savedServers = () => JSON.parse(readFileSync(join(configDir(), "servers.json"), "utf8"));
const savedIds = () => saved().launchers.map((/** @type {{ id: string }} */ l) => l.id);
const dialog = () => c.page.getByRole("dialog", { name: "Launchers" });
const listbox = (/** @type {import("playwright-core").Locator} */ scope) => scope.getByRole("listbox");
const option = (/** @type {Name} */ name) => listbox(dialog()).getByRole("option", { name });
const field = (/** @type {string} */ label) => dialog().getByLabel(label, { exact: true });
const button = (/** @type {string} */ name) => dialog().getByRole("button", { name, exact: true });
const names = () => listbox(dialog()).getByRole("option").locator(".ce-item-name").allTextContents();
const focusedText = () => c.page.evaluate(() => document.activeElement?.textContent ?? "");
const focusedId = () => c.page.evaluate(() => document.activeElement?.id);
const textOf = async (/** @type {import("playwright-core").Locator} */ locator) => (await locator.textContent()) ?? "";

/** Waits until the editor has validated what is on screen, then reports whether Save is enabled. */
async function saveEnabled(dlg = dialog(), name = "Save") {
  await until("validation to settle", () =>
    dlg.evaluate((d) => {
      const state = d.querySelector(".ce-status")?.getAttribute("data-validity");
      return state !== "checking" && state !== "pending";
    }),
  );
  return dlg.getByRole("button", { name, exact: true }).isEnabled();
}

test("the gear opens the list with the default starred and focus on the selected item", async () => {
  await c.page.locator("#treeconfig").click();
  await dialog().waitFor();
  await saveEnabled();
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
  await c.shot("list");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
});

test("arrow keys move the selection through a roving tabindex and the form follows", async () => {
  await c.page.keyboard.press("ArrowDown");
  assert.equal(await option(/Alternate/).getAttribute("aria-selected"), "true");
  assert.equal(await option(/Alternate/).getAttribute("tabindex"), "0");
  assert.equal(await option(/Shell/).getAttribute("tabindex"), "-1");
  assert.equal(await field("Name").inputValue(), "Alternate");
  assert.equal(await field("Program").inputValue(), "sh");
  assert.equal(await field("Argument 1").inputValue(), "-c");
  assert.match(await textOf(dialog().locator(".ce-willrun")), /Will run:\s*sh -c true/);
  await c.shot("detail");
  // The list is one Tab stop: Tab leaves it instead of walking the other options.
  await c.page.keyboard.press("Tab");
  assert.notEqual(await c.page.evaluate(() => document.activeElement?.getAttribute("role")), "option");
  await option(/Alternate/).focus();
});

test("editing marks the title unsaved; adding an argument updates Will run; Revert goes back", async () => {
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), false);
  await field("Name").fill("Alternate shell");
  assert.match(await textOf(dialog().locator(".ce-dirty")), /Unsaved changes/);
  await until("Save to enable", saveEnabled);
  await button("Add argument").click();
  await field("Argument 3").fill("two words");
  assert.match(await textOf(dialog().locator(".ce-willrun")), /sh -c true 'two words'/);
  await button("Revert").click();
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), false);
  assert.equal(await field("Name").inputValue(), "Alternate");
  assert.equal(await field("Argument 3").count(), 0);
  assert.equal(await button("Save").isDisabled(), true);
});

test("an empty program is an error under the field, counted in the footer, and blocks Save", async () => {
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
  await c.shot("error");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await field("Program").fill("sh");
  await until("the error to clear", async () => (await dialog().locator(".ce-error").count()) === 0);
});

test("Advanced holds the ID and environment variables; Save writes the file and the tree menu shows it", async () => {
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

test("Alt+Down reorders the list and Save persists the order; Move up undoes it", async () => {
  await c.page.locator("#treeconfig").click();
  await dialog().waitFor();
  await option(/Shell/).click();
  await c.page.keyboard.press("Alt+ArrowDown");
  assert.deepEqual(await names(), ["General", "Alt (renamed)", "Shell", "Login"]);
  assert.match(await focusedText(), /Shell/, "focus stays on the moved item");
  await until("Save to enable", saveEnabled);
  await button("Save").click();
  await until("the order to persist", () => savedIds().join() === "alt,sh,login");
  await button("Move up").click();
  assert.deepEqual(await names(), ["General", "Shell", "Alt (renamed)", "Login"]);
  await button("Revert").click();
  assert.deepEqual(await names(), ["General", "Alt (renamed)", "Shell", "Login"]);
});

test("General holds the root and the default launcher; the star follows the selection", async () => {
  await option("General").click();
  assert.equal(await field("Workspace root").inputValue(), c.root);
  assert.equal(await field("Default launcher").inputValue(), "sh");
  await field("Default launcher").selectOption("login");
  assert.match(await textOf(option(/Login/)), /default/);
  assert.doesNotMatch(await textOf(option(/Shell/)), /default/);
  await button("Revert").click();
  assert.match(await textOf(option(/Shell/)), /default/);
});

test("Add offers a blank entry and presets; Duplicate copies; ids come from the name and stay unique", async () => {
  await button("Add").click();
  const menu = dialog().getByRole("menu");
  await menu.waitFor();
  assert.deepEqual(
    (await menu.getByRole("menuitem").allTextContents()).map((t) => t.trim()),
    ["Blank launcher", "Claude in a git worktree", "Claude via Amazon Bedrock"],
  );
  await c.shot("add-menu");
  await c.page.keyboard.press("Escape"); // Esc closes the menu, not the editor
  await menu.waitFor({ state: "hidden" });
  assert.equal(await dialog().isVisible(), true);
  assert.equal(await focusedText(), "Add");
  await button("Add").click();
  await menu.waitFor();
  await menu.getByRole("menuitem", { name: "Claude via Amazon Bedrock" }).click();
  assert.equal(await field("Name").inputValue(), "Claude (Bedrock)");
  await dialog().locator("summary", { hasText: "Advanced" }).click();
  assert.equal(await field("ID").inputValue(), "claude-bedrock");
  assert.equal(await field("Variable 1 name").inputValue(), "CLAUDE_CODE_USE_BEDROCK");
  await button("Duplicate").click();
  assert.equal(await field("Name").inputValue(), "Claude (Bedrock) copy");
  assert.equal(await field("ID").inputValue(), "claude-bedrock-copy");
  await field("Name").fill("Claude (Bedrock)");
  assert.equal(await field("ID").inputValue(), "claude-bedrock-2", "an id derived from the name stays unique");
  await button("Add").click();
  await dialog().getByRole("menuitem", { name: "Blank launcher" }).click();
  assert.equal(await field("Name").inputValue(), "New launcher");
  assert.equal(await field("ID").inputValue(), "new-launcher");
  await field("Name").fill("My Tool!");
  assert.equal(await field("ID").inputValue(), "my-tool");
  await dialog().locator(".ce-problems").waitFor();
  assert.match(await textOf(dialog().locator(".ce-problems")), /problem/, "a blank program is flagged");
  await button("Revert").click();
  assert.deepEqual(await names(), ["General", "Alt (renamed)", "Shell", "Login"]);
});

test("Remove asks first; the default is reassigned with a notice; the last launcher stays", async () => {
  await option(/Shell/).click();
  await button("Remove").click();
  const confirm = dialog().getByRole("group", { name: "Confirm removal" });
  await confirm.waitFor();
  assert.match(await focusedText(), /Cancel/, "the safe answer has focus");
  await c.shot("remove-confirm");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(await names(), ["General", "Alt (renamed)", "Shell", "Login"]);
  await button("Remove").click();
  await confirm.getByRole("button", { name: "Remove Shell" }).click();
  assert.deepEqual(await names(), ["General", "Alt (renamed)", "Login"]);
  assert.match(await textOf(dialog().locator(".ce-notice")), /Default launcher is now Alt \(renamed\)\./);
  assert.match(await textOf(option(/Alt \(renamed\)/)), /default/);
  await c.shot("removed-default");
  await option(/Login/).click();
  await button("Remove").click();
  await confirm.getByRole("button", { name: "Remove Login" }).click();
  assert.equal(await button("Remove").isDisabled(), true, "the last launcher cannot be removed");
  assert.match(await textOf(dialog()), /at least one launcher is required/i);
  await button("Revert").click();
});

test("Login shell replaces the program fields and Will run names the shell", async () => {
  await option(/Login/).click();
  assert.equal(await dialog().getByRole("radio", { name: "Open a login shell" }).isChecked(), true);
  assert.equal(await field("Program").count(), 0);
  assert.match(await textOf(dialog().locator(".ce-willrun")), /your login shell/);
  await dialog().getByRole("radio", { name: "Run a program" }).check();
  await field("Program").waitFor();
  await button("Revert").click();
});

test("Esc with unsaved changes asks to discard; Keep editing keeps them; Discard closes", async () => {
  await option(/Shell/).click();
  await field("Name").fill("Changed");
  await c.page.keyboard.press("Escape");
  const ask = c.page.getByRole("dialog", { name: "Discard changes?" });
  await ask.waitFor();
  assert.match(await focusedText(), /Keep editing/);
  await c.shot("discard");
  await assertAccessible(c.page, "config-editor", { within: "dialog.ce-ask[open]" });
  await c.page.keyboard.press("Escape"); // Esc on the question means "keep editing"
  await ask.waitFor({ state: "hidden" });
  assert.equal(await field("Name").inputValue(), "Changed");
  assert.equal(await dialog().isVisible(), true);
  await button("Close").click();
  await ask.getByRole("button", { name: "Discard", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "treeconfig");
  assert.equal(saved().launchers.find((/** @type {{ id: string }} */ l) => l.id === "sh").label, "Shell");
});

test("at 600 px the list and the form stack, with a Back button", async () => {
  await c.app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win?.unmaximize();
    win?.setSize(600, 800);
  });
  await until("the window to be narrow", async () => (await c.page.evaluate(() => window.innerWidth)) <= 640);
  await c.page.locator("#treeconfig").click();
  await dialog().waitFor();
  await listbox(dialog()).waitFor();
  assert.equal(await field("Name").isVisible(), false, "the form waits until an item is picked");
  await c.shot("narrow-list");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await option(/Alt/).click();
  assert.equal(await field("Name").isVisible(), true);
  assert.equal(await dialog().getByRole("listbox").isVisible(), false);
  await c.shot("narrow-detail");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await button("Back").click();
  assert.equal(await dialog().getByRole("listbox").isVisible(), true);
  assert.match(await focusedText(), /Alt/);
  await button("Close").click();
  await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1280, 800));
  await until("the window to be wide", async () => (await c.page.evaluate(() => window.innerWidth)) > 900);
});

test("server commands use the same editor with a project directory and no login shell", async () => {
  await c.page.locator("#servers summary").click();
  await c.page.locator("#serverconfig").click();
  const servers = c.page.getByRole("dialog", { name: "Server commands" });
  await servers.waitFor();
  await listbox(servers).waitFor();
  const serverButton = (/** @type {string} */ name) => servers.getByRole("button", { name, exact: true });
  const directory = servers.getByLabel("Project directory", { exact: true });
  assert.deepEqual(await listbox(servers).getByRole("option").locator(".ce-item-name").allTextContents(), [
    "General",
    "Dev",
  ]);
  assert.equal(await servers.getByRole("radio").count(), 0, "servers cannot be login shells");
  await directory.fill("sub/dir");
  await serverButton("Add").click();
  await servers.getByRole("menuitem", { name: "Development server" }).click();
  await servers.locator(".ce-problems").waitFor();
  await c.shot("servers");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  // sub/dir does not exist under the root: the server says so, and Save stays off.
  assert.equal(await serverButton("Save").isDisabled(), true);
  await listbox(servers).getByRole("option", { name: /Dev\b/ }).first().click();
  assert.match(await textOf(servers.locator(".ce-error")), /No such directory/);
  await directory.fill("");
  await until("Save to enable", () => saveEnabled(servers));
  await serverButton("Save").click();
  await until("servers.json to change", () => savedServers().servers.length === 2);
  assert.equal(savedServers().servers[1].command.join(" "), "pnpm dev");
  await serverButton("Close").click();
  await servers.waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "serverconfig");
});
