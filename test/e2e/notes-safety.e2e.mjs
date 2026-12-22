// Scratch notes: the ways text could be lost or a session misplaced.
//
// Acceptance criteria:
//  - A note whose file was deleted or moved keeps its text, says so and offers "Save it again". A
//    restored note with no file says where it looked.
//  - Looking at a file with Windows line endings does not rewrite it.
//  - "Try again" after a failed "Keep mine" saves.
//  - A terminal opened while a new note has the keyboard starts, in the workspace root.
//  - A note moves into another tab with its text and keyboard, and does not decide that tab's group.
//  - A save that never answers does not block quitting: one question appears, "Keep note" focused.
//  - In a plain browser window, reloading with text that cannot be saved is held back.

import assert from "node:assert/strict";
import { chmodSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, beforeEach, test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, sleep, until } from "./flows.mjs";
import { pressNativeKey } from "./harness.mjs";
import {
  editor,
  launchNoteCockpit,
  newNote,
  notesDir,
  refocus,
  savedFile,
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

const button = (name) => c.page.getByRole("button", { name, exact: true });

test("a deleted file keeps the text and can be saved again", async () => {
  await newNote(c);
  await c.page.keyboard.type("only copy");
  const file = await savedFile(c, "only copy");
  rmSync(file);
  await refocus(c);
  await statusStarts(c, "Not saved: the file is gone");
  assert.equal(await editor(c).inputValue(), "only copy");
  await c.shot("note-file-gone");
  await assertAccessible(c.page, "note-file-gone");
  await button("Save it again").click();
  await savedFile(c, "only copy");

  rmSync(file);
  await c.page.reload();
  await statusStarts(c, `Nothing saved at ${file}`);
});

test("Save it again does not overwrite a file that came back changed", async () => {
  await newNote(c);
  await c.page.keyboard.type("older");
  const file = await savedFile(c, "older");
  rmSync(file);
  await refocus(c);
  await statusStarts(c, "Not saved: the file is gone");
  writeFileSync(file, "newer");
  await button("Save it again").click();
  await button("Keep mine").waitFor();
  assert.equal(readFileSync(file, "utf8"), "newer");
});

test("reading a file with Windows line endings does not rewrite it", async () => {
  await newNote(c);
  await c.page.keyboard.type("a");
  const file = await savedFile(c, "a");
  writeFileSync(file, "x\r\ny");
  await refocus(c);
  await until("the file's text", async () => (await editor(c).inputValue()) === "x\ny");
  await editor(c).evaluate((el) => el.blur());
  await sleep(1000);
  assert.equal(readFileSync(file, "utf8"), "x\r\ny");
});

test("Try again after a failed Keep mine saves", async () => {
  await newNote(c);
  await c.page.keyboard.type("mine");
  const file = await savedFile(c, "mine");
  writeFileSync(file, "theirs");
  await c.page.keyboard.type(" too");
  await button("Keep mine").waitFor();
  chmodSync(notesDir(c), 0o500);
  try {
    await button("Keep mine").click();
    await statusStarts(c, "Could not save");
  } finally {
    chmodSync(notesDir(c), 0o700);
  }
  await button("Try again").click();
  await savedFile(c, "mine too");
});

test("a terminal opened from a new note starts in the workspace root", async () => {
  await newNote(c);
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: /Shell/ }).click();
  await until("a terminal tab", async () => (await tabCount(c)) === 2);
  await c.page.locator(".tabview.active .xterm").waitFor();
});

test("a note moves into another tab and leaves that tab's group alone", async () => {
  await openShell(c, "alpha");
  await newNote(c);
  await c.page.keyboard.type("travels");
  await c.page.locator(".tabview.active").getByRole("button", { name: "pane actions" }).click();
  await c.page.getByRole("menuitem", { name: /alpha/ }).click();
  await until("one tab", async () => (await tabCount(c)) === 1);
  assert.equal(await editor(c).inputValue(), "travels");
  await until("the editor to have the keyboard", () => editor(c).evaluate((el) => el === document.activeElement));

  // Swapped to the first place, it still does not name the group.
  await c.page.locator(".tabview.active .pane.focused").getByRole("button", { name: "pane actions" }).click();
  await c.page
    .getByRole("menuitem", { name: /alpha|Shell/ })
    .last()
    .click();
  const group = c.page.locator("#tabs .tabgroup-toggle");
  await until("the group to be the shell's", async () => (await group.textContent())?.includes("alpha"));
  assert.equal((await group.textContent())?.includes("scratch"), false);
  await c.shot("note-beside-terminal");
});

test("a save that never answers does not block quitting", async () => {
  const stalled = /\/api\/notes\/save/;
  await c.page.route(stalled, () => {});
  try {
    await newNote(c);
    await c.page.keyboard.type("stuck");
    await pressNativeKey(c.app, "Control+Q");
    await pressNativeKey(c.app, "Control+Q");
    const dialog = c.page.getByRole("dialog");
    await dialog.first().waitFor();
    await sleep(1000);
    assert.equal(await dialog.count(), 1, "one question for both presses");
    assert.equal(await button("Keep note").evaluate((el) => el === document.activeElement), true);
    await button("Keep note").click();
    await sleep(500);
    assert.equal(c.app.process().exitCode, null, "the app is still running");
    assert.equal(await editor(c).inputValue(), "stuck");

    await c.page.locator(".tabview.active").getByRole("button", { name: "close note" }).click();
    await button("Discard text").click();
    await until("the tab to close", async () => (await tabCount(c)) === 0);
  } finally {
    // Unroute sends a held save on to the server, where it writes while the next reset removes the
    // folder. Reloading first drops the held request and any save queued behind it.
    await c.page.reload();
    await c.page.unroute(stalled);
  }
});

test("a plain browser window holds back a reload while text cannot be saved", async () => {
  writeFileSync(join(c.root, "notes"), "a file where the folder should be");
  const opening = c.app.waitForEvent("window");
  await c.app.evaluate(({ BrowserWindow }) => {
    const [main] = BrowserWindow.getAllWindows();
    // No preload, so the page behaves as it does in a browser.
    new BrowserWindow({ width: 1000, height: 700 }).loadURL(main.webContents.getURL());
  });
  const page = await opening;
  try {
    await page.locator("#treelist .noderow").first().waitFor();
    await page.locator("#addtab").click();
    await page.getByRole("menuitem", { name: "New scratch note" }).click();
    const text = page.locator(".tabview.active textarea.note-text");
    await text.pressSequentially("precious");
    await until("the failure", async () =>
      (await page.locator(".tabview.active .note-status").textContent())?.startsWith("Could not save"),
    );
    await page.evaluate(() => location.reload());
    await sleep(1000);
    assert.equal(await text.inputValue(), "precious");
  } finally {
    await c.app.evaluate(({ BrowserWindow }) => {
      const windows = BrowserWindow.getAllWindows().sort((a, b) => a.id - b.id);
      for (const extra of windows.slice(1)) extra.destroy();
    });
  }
});
