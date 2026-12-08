// Scratch notes (UX-CONVENTIONS.md "Scratch notes").
//
// Acceptance criteria:
//  - "New scratch note" in the + menu, or Ctrl+Shift+N from a terminal, opens a tab with a focused
//    markdown editor. No file exists until there is text.
//  - Typing saves a .md file in the notes folder (default notes/scratch under the workspace root)
//    and the pane says where.
//  - "Copy all" puts the whole note on the clipboard.
//  - A reload brings the note back with its text. Closing the tab keeps the file, including text
//    typed just before.
//  - A file changed elsewhere is never overwritten without asking: "Keep mine" or "Load file".
//  - When the note cannot be saved, closing asks first and "Keep note" keeps it.
//  - The folder is a setting in the config editor's General page.
//  - Quitting (Ctrl+Q) saves text typed just before it.

import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit, pressNativeKey } from "./harness.mjs";

let c;
before(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"] });
});
after(async () => {
  await c?.close();
});
beforeEach(async () => {
  // Every test starts with no tabs, so none depends on another's leftovers.
  await c.page.evaluate(() => localStorage.clear());
  await c.page.reload();
  await c.page.locator("#treelist .noderow").first().waitFor();
});

const notesDir = () => join(c.root, "notes", "scratch");
const files = (dir = notesDir()) => {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
};
const editor = () => c.page.locator(".tabview.active textarea.note-text");
const status = () => c.page.locator(".tabview.active .note-status");
const tabs = () => c.page.locator("#tabs .tab").count();
const emptyNotes = () => rmSync(join(c.root, "notes"), { recursive: true, force: true });

async function newNote() {
  const had = await tabs();
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "New scratch note" }).click();
  await until("the note's tab", async () => (await tabs()) > had);
  await editor().waitFor();
}

/** The one note file, once it holds `text`. */
async function savedFile(text, dir = notesDir()) {
  await until(`the note to be saved as ${JSON.stringify(text)}`, () => {
    const [name] = files(dir);
    return name !== undefined && readFileSync(join(dir, name), "utf8") === text;
  });
  return join(dir, files(dir)[0]);
}

const clickClose = () => c.page.locator("#tabs .tab .x").last().click();

test("new note from the + menu: focused, saved as markdown, copied whole, back after a reload", async () => {
  emptyNotes();
  await newNote();
  assert.equal(await editor().evaluate((el) => el === document.activeElement), true, "the editor has focus");
  assert.deepEqual(files(), [], "no file before there is text");
  await c.shot("note-empty");

  await c.page.keyboard.type("# Title\nalpha");
  const file = await savedFile("# Title\nalpha");
  assert.match(file, /\d{4}-\d{2}-\d{2}-\d{6}\.md$/);
  await until("the pane to say where", async () => (await status().textContent())?.includes(file));
  await c.shot("note-saved");
  await assertAccessible(c.page, "note");

  await c.app.evaluate(({ clipboard }) => clipboard.writeText(""));
  await c.page.getByRole("button", { name: "Copy all" }).click();
  await until("the clipboard", async () => (await c.app.evaluate(({ clipboard }) => clipboard.readText())) !== "");
  assert.equal(await c.app.evaluate(({ clipboard }) => clipboard.readText()), "# Title\nalpha");

  await c.page.reload();
  await until("the note to come back", async () => (await editor().inputValue()) === "# Title\nalpha");
});

test("Ctrl+Shift+N from a terminal opens a note; closing the tab keeps text typed just before", async () => {
  emptyNotes();
  await openShell(c, "alpha");
  await c.page.keyboard.press("Control+Shift+N");
  await editor().waitFor();
  await until("the editor to have focus", () => editor().evaluate((el) => el === document.activeElement));
  await c.page.keyboard.type("last words");
  await clickClose();
  await until("the tab to close", async () => (await tabs()) === 1);
  await savedFile("last words");
});

test("a file changed elsewhere is not overwritten until asked", async () => {
  emptyNotes();
  await newNote();
  await c.page.keyboard.type("mine");
  const file = await savedFile("mine");
  writeFileSync(file, "theirs");
  await c.page.keyboard.type(" more");
  await c.page.getByRole("button", { name: "Keep mine" }).waitFor();
  assert.equal(readFileSync(file, "utf8"), "theirs");
  await c.shot("note-conflict");
  await assertAccessible(c.page, "note-conflict");
  await c.page.getByRole("button", { name: "Keep mine" }).click();
  await savedFile("mine more");

  writeFileSync(file, "theirs again");
  await editor().focus();
  await c.page.keyboard.type("!");
  await c.page.getByRole("button", { name: "Load file" }).click();
  await until("the file's text", async () => (await editor().inputValue()) === "theirs again");
});

test("when saving fails, closing asks and Keep note keeps the text", async () => {
  emptyNotes();
  writeFileSync(join(c.root, "notes"), "a file where the folder should be");
  await newNote();
  await c.page.keyboard.type("precious");
  await until("the failure", async () => (await status().textContent())?.startsWith("Could not save"));
  await c.shot("note-save-failed");
  await clickClose();
  const dialog = c.page.getByRole("dialog");
  await dialog.waitFor();
  await c.shot("note-close-question");
  await assertAccessible(c.page, "note-close-question");
  await dialog.getByRole("button", { name: "Keep note" }).click();
  assert.equal(await editor().inputValue(), "precious");
  await clickClose();
  await dialog.getByRole("button", { name: "Discard text" }).click();
  await until("the tab to close", async () => (await tabs()) === 0);
  emptyNotes();
});

test("the notes folder is a General setting, applied to the next note", async () => {
  await c.page.locator("#treeconfig").click();
  await c.page.getByRole("option", { name: "General" }).click();
  await c.page.getByLabel("Scratch notes folder").fill("pad");
  await c.shot("note-setting");
  await assertAccessible(c.page, "note-setting");
  const save = c.page.getByRole("button", { name: "Save", exact: true });
  await until("Save to be enabled", () => save.isEnabled());
  await save.click();
  await until("the file to hold the setting", () => JSON.parse(readFileSync(c.configPath, "utf8")).notesDir === "pad");
  // The editor moves focus to Close once the save has finished; only then does Close close at once.
  const close = c.page.locator("dialog.ce").getByRole("button", { name: "Close" });
  await until("the save to settle", () => close.evaluate((b) => b === document.activeElement));
  await close.click();
  await c.page.locator("dialog.ce").waitFor({ state: "detached" });
  await newNote();
  await c.page.keyboard.type("elsewhere");
  await savedFile("elsewhere", join(c.root, "pad"));
});

// Last in the file: it ends the app.
test("quitting saves text typed just before", async () => {
  await newNote();
  await c.page.keyboard.type("on the way out");
  const gone = new Promise((resolve) => c.app.process().once("exit", resolve));
  await pressNativeKey(c.app, "Control+Q");
  await gone;
  const dir = join(c.root, "pad"); // the folder the settings test chose
  const texts = files(dir).map((name) => readFileSync(join(dir, name), "utf8"));
  assert.ok(texts.includes("on the way out"), texts.join(" | "));
});
