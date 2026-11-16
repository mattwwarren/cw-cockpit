// Ctrl-click on a printed path opens its preview beside the terminal.
//
// Acceptance criteria:
//  - a plain click on a printed path opens nothing;
//  - Ctrl-click opens the preview beside the terminal, and the terminal keeps focus;
//  - a second Ctrl-click on the same path focuses the existing preview and adds no pane;
//  - a path with :42 opens the file;
//  - a relative path resolves against the terminal's directory;
//  - the preview moves to its own tab through the pane menu, still renders, and the tab group is unchanged;
//  - Ctrl+Tab with focus inside the preview switches tabs;
//  - typing with the preview focused sends nothing to the terminal;
//  - after a reload the preview is restored by path and renders.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, sessionOf, sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";
import { activeTabIndex, paneCount, tabCount } from "./pane-kit.mjs";
import { FRAME, openPreviewPage, previewFrame, untilFrameShows, writeWorkspaceFile } from "./preview-kit.mjs";
import { cellCentre, find } from "./terminal-cells-kit.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/**
 * Prints `text` as a line in the shell, then waits until that output line is on screen.
 * @param {Cockpit} c
 * @param {string} text
 */
async function printLine(c, text) {
  await focusTerminal(c.page);
  await c.page.keyboard.type(`printf '%s\\n' ${text}\n`);
  await until(`${text} on screen`, () => {
    try {
      find(c, text);
      return true;
    } catch {
      return false;
    }
  });
  return find(c, text);
}

/**
 * Clicks the printed text, `offset` characters in from its start, with Control when `withCtrl`.
 * @param {Cockpit} c
 * @param {string} text
 * @param {boolean} withCtrl
 * @param {number} [offset]
 */
async function clickPrinted(c, text, withCtrl, offset = 3) {
  const { row, col } = find(c, text);
  const at = await cellCentre(c, col + offset, row);
  await c.page.mouse.move(at.x, at.y);
  if (withCtrl) await c.page.keyboard.down("Control");
  await c.page.mouse.click(at.x, at.y);
  if (withCtrl) await c.page.keyboard.up("Control");
}

test("a plain click on a printed path opens nothing; Ctrl-click opens the preview beside the terminal", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(c, "alpha/notes.md", "# Beside\n");
    await openShell(c, "alpha");
    await printLine(c, path);
    await clickPrinted(c, path, false);
    await sleep(400);
    assert.equal(await paneCount(c), 1, "a plain click opened a preview");
    await clickPrinted(c, path, true);
    await until("the preview beside the terminal", async () => (await paneCount(c)) === 2);
    await untilFrameShows(c, "Beside");
    assert.equal(await c.page.locator(".tabview.active .pane.focused .xterm").count(), 1, "the terminal lost focus");
  } finally {
    await c.close();
  }
});

test("a second Ctrl-click on the same path focuses the existing preview and adds no pane", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    // Relative: a long absolute path wraps once the split narrows the terminal.
    writeWorkspaceFile(c, "alpha/again.md", "# Again\n");
    await openShell(c, "alpha");
    await printLine(c, "again.md");
    await clickPrinted(c, "again.md", true);
    await until("the preview", async () => (await paneCount(c)) === 2);
    // A different character of the same path: a real mouse move onto the link, not a repeat press.
    await clickPrinted(c, "again.md", true, 6);
    await sleep(400);
    assert.equal(await paneCount(c), 2, "a repeat opened a second preview");
    assert.equal(
      await c.page.locator(".tabview.active .pane.focused .preview-frame").count(),
      1,
      "the preview is not focused",
    );
  } finally {
    await c.close();
  }
});

test("a path with :42 opens the file, and a relative path resolves against the terminal's directory", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    writeWorkspaceFile(c, "alpha/lines.md", "# Lines\n");
    writeWorkspaceFile(c, "alpha/sub.md", "# Sub\n");
    await openShell(c, "alpha");
    await printLine(c, "lines.md:42");
    await clickPrinted(c, "lines.md:42", true);
    await until("the :42 preview", async () => (await paneCount(c)) === 2);
    await untilFrameShows(c, "Lines", "lines.md");
    await printLine(c, "sub.md");
    await clickPrinted(c, "sub.md", true);
    await until("the relative preview", async () => (await paneCount(c)) === 3);
    await untilFrameShows(c, "Sub", "sub.md");
  } finally {
    await c.close();
  }
});

test("the preview moves to its own tab, still renders, and a Ctrl+Tab from inside it switches tabs", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    writeWorkspaceFile(c, "alpha/moved.md", "# Moved\n\nBody line.\n");
    await openShell(c, "alpha");
    await printLine(c, "moved.md");
    await clickPrinted(c, "moved.md", true);
    await until("the preview", async () => (await paneCount(c)) === 2);
    await untilFrameShows(c, "Moved");
    const preview = c.page.locator(".tabview.active .pane", { has: c.page.locator(".preview-frame") });
    await preview.locator(".movebtn").click();
    await c.page.locator("#menu [role='menuitem']", { hasText: "Move to new tab" }).click();
    await until("the new tab", async () => (await tabCount(c)) === 2);
    await untilFrameShows(c, "Moved");
    await c.shot("moved-tab");
    const before = await activeTabIndex(c);
    assert.equal(before, 1, "the moved preview's tab is active");
    await previewFrame(c).locator("body").click();
    await c.page.keyboard.press("Control+Tab");
    await until("Ctrl+Tab to switch tabs", async () => (await activeTabIndex(c)) !== before);
  } finally {
    await c.close();
  }
});

test("typing with the preview focused sends nothing to the terminal", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    writeWorkspaceFile(c, "alpha/typed.md", "# Typed\n");
    await openShell(c, "alpha");
    await printLine(c, "typed.md");
    await clickPrinted(c, "typed.md", true);
    await until("the preview", async () => (await paneCount(c)) === 2);
    await untilFrameShows(c, "Typed");
    await previewFrame(c).locator("body").click();
    await c.page.keyboard.type("zzqq-typed-nothing");
    await sleep(500);
    assert.ok(!c.tmux(["capture-pane", "-p", "-t", sessionOf(c)]).includes("zzqq-typed-nothing"));
  } finally {
    await c.close();
  }
});

test("after a reload the preview is restored by its path and renders", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    const path = writeWorkspaceFile(c, "alpha/restored.md", "# Restored\n");
    await openPreviewPage(c, path);
    await untilFrameShows(c, "Restored");
    await c.page.reload();
    await c.page.locator(FRAME).waitFor();
    await untilFrameShows(c, "Restored");
  } finally {
    await c.close();
  }
});
