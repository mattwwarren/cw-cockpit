// Config editor, second half (the first is config-editor.e2e.mjs, which lists the acceptance criteria):
// adding, duplicating and removing entries, login shell, the discard guard, a missing file, the
// stacked layout and server commands. Same fixtures and reset as the first file (config-editor-kit.mjs).
//
// The discard question (#52) is the shared yes/no modal, mounted inside the editor:
//  - it has the shared dialog's look and passes the accessibility scan on its own;
//  - Ctrl+S while it is up is still taken from the browser and saves nothing;
//  - Esc keeps editing and puts focus back where it was.

import assert from "node:assert/strict";
import { readFileSync, unlinkSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import {
  button,
  configFile,
  dialog,
  field,
  focusedId,
  focusedText,
  launch,
  listbox,
  names,
  openEditor,
  option,
  reset,
  saved,
  savedServers,
  saveEnabled,
  textOf,
} from "./config-editor-kit.mjs";
import { sleep, until } from "./flows.mjs";

/** @type {import("./flows.mjs").Cockpit} */
let c;
before(async () => {
  c = await launch();
});
after(async () => {
  await c?.close();
});
beforeEach(reset);

test("Add offers a blank entry and presets; Duplicate copies; ids come from the name and stay unique", async () => {
  await openEditor();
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
  assert.deepEqual(await names(), ["General", "Shell", "Alternate", "Login"]);
});

test("Remove asks first; the default is reassigned with a notice; the last launcher stays", async () => {
  await openEditor();
  await option(/Shell/).click();
  await button("Remove").click();
  const confirm = dialog().getByRole("group", { name: "Confirm removal" });
  await confirm.waitFor();
  assert.match(await focusedText(), /Cancel/, "the safe answer has focus");
  await c.shot("remove-confirm");
  await confirm.getByRole("button", { name: "Cancel" }).click();
  assert.deepEqual(await names(), ["General", "Shell", "Alternate", "Login"]);
  await button("Remove").click();
  await confirm.getByRole("button", { name: "Remove Shell" }).click();
  assert.deepEqual(await names(), ["General", "Alternate", "Login"]);
  assert.match(await textOf(dialog().locator(".ce-notice")), /Default launcher is now Alternate\./);
  assert.match(await textOf(option(/Alternate/)), /default/);
  await c.shot("removed-default");
  await option(/Login/).click();
  await button("Remove").click();
  await confirm.getByRole("button", { name: "Remove Login" }).click();
  assert.equal(await button("Remove").isDisabled(), true, "the last launcher cannot be removed");
  assert.match(await textOf(dialog()), /at least one launcher is required/i);
});

test("Login shell replaces the program fields; Revert forgets a program typed before it", async () => {
  await openEditor();
  await option(/Login/).click();
  assert.equal(await dialog().getByRole("radio", { name: "Open a login shell" }).isChecked(), true);
  assert.equal(await field("Program").count(), 0);
  assert.match(await textOf(dialog().locator(".ce-willrun")), /your login shell/);
  await dialog().getByRole("radio", { name: "Run a program" }).check();
  await field("Program").fill("typed-before-revert");
  await dialog().getByRole("radio", { name: "Open a login shell" }).check();
  await field("Name").fill("Login edited"); // something to revert
  await button("Revert").click();
  assert.equal(await dialog().getByRole("radio", { name: "Open a login shell" }).isChecked(), true);
  await dialog().getByRole("radio", { name: "Run a program" }).check();
  assert.equal(await field("Program").inputValue(), "", "the pre-Revert program is not resurrected");
});

test("Esc with unsaved changes asks to discard; Keep editing keeps them; Discard closes", async () => {
  await openEditor();
  await option(/Shell/).click();
  await field("Name").fill("Changed");
  assert.equal(await saveEnabled(), true, "the edit could be saved");
  await c.page.keyboard.press("Escape");
  const ask = c.page.getByRole("dialog", { name: "Discard changes?" });
  await ask.waitFor();
  assert.match(await focusedText(), /Keep editing/);
  await c.shot("discard");
  assert.equal(
    await ask.evaluate((el) => getComputedStyle(el).fontSize),
    await c.page.evaluate(() => getComputedStyle(document.body).fontSize),
    "the question does not take the editor's smaller text",
  );
  await assertAccessible(c.page, "config-editor", { within: "dialog.launch-values[open]" });
  await c.page.evaluate(() => {
    window.addEventListener("keydown", (event) => {
      if (event.key.toLowerCase() === "s") document.body.dataset.savePrevented = String(event.defaultPrevented);
    });
  });
  await c.page.keyboard.press("Control+s");
  assert.equal(await c.page.evaluate(() => document.body.dataset.savePrevented), "true");
  await sleep(500); // a save that should not happen would have reached the file by now
  assert.equal(saved().launchers.find((/** @type {{ id: string }} */ l) => l.id === "sh").label, "Shell");
  await c.page.keyboard.press("Escape"); // Esc on the question means "keep editing"
  await ask.waitFor({ state: "hidden" });
  assert.equal(await field("Name").inputValue(), "Changed");
  assert.equal(await field("Name").evaluate((el) => el === document.activeElement), true, "focus is back on Name");
  assert.equal(await dialog().isVisible(), true);
  await button("Close").click();
  await ask.getByRole("button", { name: "Discard", exact: true }).click();
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "treeconfig");
  assert.equal(saved().launchers.find((/** @type {{ id: string }} */ l) => l.id === "sh").label, "Shell");
});

test("a missing config file opens clean: no unsaved mark, nothing to discard", async () => {
  unlinkSync(configFile("config.json"));
  await c.page.locator("#treeconfig").click();
  await dialog().waitFor();
  await listbox(dialog()).waitFor();
  assert.equal(await dialog().locator(".ce-dirty").isVisible(), false);
  assert.match(await textOf(dialog().locator(".ce-path")), /Will be created|New file/i);
  assert.equal(await button("Revert").isDisabled(), true);
  await c.page.keyboard.press("Escape");
  await dialog().waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "treeconfig");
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
  await option(/Alternate/).click();
  assert.equal(await field("Name").isVisible(), true);
  assert.equal(await field("Arguments").isVisible(), true);
  assert.equal(await dialog().getByRole("listbox").isVisible(), false);
  await c.shot("narrow-detail");
  await assertAccessible(c.page, "config-editor", { within: "dialog[open]" });
  await button("Back").click();
  assert.equal(await dialog().getByRole("listbox").isVisible(), true);
  assert.match(await focusedText(), /Alternate/);
  await button("Close").click();
});

test("server commands use the same editor with a project directory and no login shell", async () => {
  if (!(await c.page.locator("#servers[open]").count())) await c.page.locator("#servers summary").click();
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
  const argumentsField = servers.getByLabel("Arguments", { exact: true });
  assert.equal(await argumentsField.inputValue(), "dev");
  await argumentsField.fill("dev --port 3000");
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
  await until(
    "servers.json to change",
    () => savedServers().servers[1]?.command.join("\u241f") === "pnpm\u241fdev\u241f--port\u241f3000",
  );
  assert.deepEqual(savedServers().servers[1]?.command, ["pnpm", "dev", "--port", "3000"]);
  await serverButton("Close").click();
  await servers.waitFor({ state: "hidden" });
  assert.equal(await focusedId(), "serverconfig");
});

test("field hints are the schema's descriptions (one source with the server)", async () => {
  const schema = JSON.parse(readFileSync(new URL("../../config.schema.json", import.meta.url), "utf8"));
  const itemProps = schema.properties.launchers.items.properties;
  const hintOf = async (/** @type {string} */ label) => {
    const describedBy = await field(label).getAttribute("aria-describedby");
    return textOf(dialog().locator(`[id="${describedBy?.split(" ")[0]}"]`));
  };
  await openEditor();
  await option(/General/).click();
  assert.equal(await hintOf("Workspace root"), schema.properties.root.description);
  assert.equal(await hintOf("Default launcher"), schema.properties.default.description);
  await option(/Alternate/).click();
  assert.equal(await hintOf("Name"), itemProps.label.description);
  assert.equal(await hintOf("Program"), itemProps.command.description);
  await dialog().locator("summary", { hasText: "Advanced" }).click();
  assert.equal(await hintOf("ID"), itemProps.id.description);
});

test("Ctrl+S saves while the editor is open; it does nothing when there is nothing valid to save", async () => {
  await openEditor();
  await option(/Alternate/).click();
  await field("Name").focus();
  await c.page.keyboard.press("Control+s");
  assert.equal(saved().launchers[1].label, "Alternate", "nothing to save: Ctrl+S does nothing");
  await field("Name").fill("Saved by key");
  await until("Save to enable", saveEnabled);
  await c.page.keyboard.press("Control+s");
  await until("config.json to change", () => saved().launchers[1].label === "Saved by key");
  assert.equal(await dialog().isVisible(), true, "saving keeps the editor open");
  // Invalid content cannot be saved by the key either.
  await field("Name").fill("Invalid now");
  await field("Program").fill("");
  await dialog().locator(".ce-problems").waitFor();
  await c.page.keyboard.press("Control+s");
  assert.equal(saved().launchers[1].label, "Saved by key");
  await button("Revert").click();
  await button("Close").click();
  await dialog().waitFor({ state: "hidden" });
});
