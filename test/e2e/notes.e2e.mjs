// Scratch notes (UX-CONVENTIONS.md "Scratch notes"). The ways text could be lost are in
// notes-safety.e2e.mjs.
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
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { pressNativeKey } from "./harness.mjs";
import {
  clickTabClose,
  editor,
  files,
  launchNoteCockpit,
  newNote,
  notesDir,
  savedFile,
  status,
  statusStarts,
  tabCount,
} from "./note-flows.mjs";

let c;
let reset;
before(async () => {
  ({ c, reset } = await launchNoteCockpit());
});
after(async () => {
  await c?.close();
});
beforeEach(() => reset());

test("new note from the + menu: focused, saved as markdown, copied whole, back after a reload", async () => {
  await newNote(c);
  assert.equal(await editor(c).evaluate((el) => el === document.activeElement), true, "the editor has focus");
  assert.deepEqual(files(notesDir(c)), [], "no file before there is text");
  await c.shot("note-empty");

  await c.page.keyboard.type("# Title\nalpha");
  const file = await savedFile(c, "# Title\nalpha");
  assert.match(file, /\d{4}-\d{2}-\d{2}-\d{6}\.md$/);
  await until("the pane to say where", async () => (await status(c).textContent())?.includes(file));
  await c.shot("note-saved");
  await assertAccessible(c.page, "note");

  await c.app.evaluate(({ clipboard }) => clipboard.writeText(""));
  await c.page.getByRole("button", { name: "Copy all" }).click();
  await until("the clipboard", async () => (await c.app.evaluate(({ clipboard }) => clipboard.readText())) !== "");
  assert.equal(await c.app.evaluate(({ clipboard }) => clipboard.readText()), "# Title\nalpha");

  await c.page.reload();
  await until("the note to come back", async () => (await editor(c).inputValue()) === "# Title\nalpha");
});

test("Ctrl+Shift+N from a terminal opens a note; closing the tab keeps text typed just before", async () => {
  await openShell(c, "alpha");
  await c.page.keyboard.press("Control+Shift+N");
  await editor(c).waitFor();
  await until("the editor to have focus", () => editor(c).evaluate((el) => el === document.activeElement));
  await c.page.keyboard.type("last words");
  await clickTabClose(c);
  await until("the tab to close", async () => (await tabCount(c)) === 1);
  await savedFile(c, "last words");
});

test("a file changed elsewhere is not overwritten until asked", async () => {
  await newNote(c);
  await c.page.keyboard.type("mine");
  const file = await savedFile(c, "mine");
  writeFileSync(file, "theirs");
  await c.page.keyboard.type(" more");
  await c.page.getByRole("button", { name: "Keep mine" }).waitFor();
  assert.equal(readFileSync(file, "utf8"), "theirs");
  await c.shot("note-conflict");
  await assertAccessible(c.page, "note-conflict");
  await c.page.getByRole("button", { name: "Keep mine" }).click();
  await savedFile(c, "mine more");

  writeFileSync(file, "theirs again");
  await editor(c).focus();
  await c.page.keyboard.type("!");
  await c.page.getByRole("button", { name: "Load file" }).click();
  await until("the file's text", async () => (await editor(c).inputValue()) === "theirs again");
});

test("when saving fails, closing asks and Keep note keeps the text", async () => {
  writeFileSync(join(c.root, "notes"), "a file where the folder should be");
  await newNote(c);
  await c.page.keyboard.type("precious");
  await statusStarts(c, "Could not save");
  await c.shot("note-save-failed");
  await clickTabClose(c);
  const dialog = c.page.getByRole("dialog");
  await dialog.waitFor();
  await c.shot("note-close-question");
  await assertAccessible(c.page, "note-close-question");
  await dialog.getByRole("button", { name: "Keep note" }).click();
  assert.equal(await editor(c).inputValue(), "precious");
  await clickTabClose(c);
  await dialog.getByRole("button", { name: "Discard text" }).click();
  await until("the tab to close", async () => (await tabCount(c)) === 0);
  rmSync(join(c.root, "notes"));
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
  await newNote(c);
  await c.page.keyboard.type("elsewhere");
  await savedFile(c, "elsewhere", join(c.root, "pad"));
});

// Last in the file: it ends the app.
test("quitting saves text typed just before", async () => {
  await newNote(c);
  await c.page.keyboard.type("on the way out");
  const gone = new Promise((resolve) => c.app.process().once("exit", resolve));
  await pressNativeKey(c.app, "Control+Q");
  await gone;
  const texts = files(notesDir(c)).map((name) => readFileSync(join(notesDir(c), name), "utf8"));
  assert.deepEqual(texts, ["on the way out"]);
});
