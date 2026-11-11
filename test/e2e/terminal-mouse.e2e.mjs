// The mouse in a plain shell, where the hidden tmux owns it: selection, copy and links.
//
// Acceptance criteria:
//  - Dragging across text in a shell puts that text on the system clipboard (tmux copies on
//    release and sends it out as OSC 52; the pane must honour that write).
//  - Shift-drag makes a selection the terminal keeps (not tmux's); Ctrl+Shift+C copies it.
//  - Cmd-click (Ctrl-click off a Mac) on a URL opens it in the system browser; a plain click
//    does not.
//  - The hidden tmux has no mouse binding (right-click menu, Ctrl- or Alt-drag) that splits, moves, kills or respawns its panes: the
//    cockpit owns the layout, and a tmux pane it does not know about would be lost.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit, pressNativeKey } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** The one tmux session's name (each test opens exactly one shell). */
function sessionOf(/** @type {Cockpit} */ c) {
  const names = c.tmux(["list-sessions", "-F", "#{session_name}"]).split("\n").filter(Boolean);
  assert.equal(names.length, 1, `expected one tmux session, got ${names.join(", ")}`);
  return `=${names[0]}:`;
}

/** Page coordinates of the centre of cell (col, row) in the focused pane. */
async function cellCentre(/** @type {Cockpit} */ c, /** @type {number} */ col, /** @type {number} */ row) {
  const [cols, rows] = c
    .tmux(["display", "-p", "-t", sessionOf(c), "#{pane_width} #{pane_height}"])
    .trim()
    .split(" ");
  const box = await c.page.locator(".tabview.active .pane.focused .xterm-screen").first().boundingBox();
  assert.ok(box, "the focused pane has no terminal screen");
  const w = box.width / Number(cols);
  const h = box.height / Number(rows);
  return { x: box.x + (col + 0.5) * w, y: box.y + (row + 0.5) * h };
}

/** Row and column where `marker` is drawn on the visible screen, looked up in tmux. */
function find(/** @type {Cockpit} */ c, /** @type {string} */ marker) {
  const lines = c.tmux(["capture-pane", "-p", "-t", sessionOf(c)]).split("\n");
  // The command line echoes the marker too; the output line is the one that is only the marker.
  const row = lines.findIndex((line) => line.trimEnd() === marker);
  assert.ok(row >= 0, `marker ${marker} not on screen:\n${lines.join("\n")}`);
  return { row, col: 0 };
}

const readClipboard = (/** @type {Cockpit} */ c) => c.app.evaluate(({ clipboard }) => clipboard.readText());

test("dragging across shell output copies it to the system clipboard", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await c.page.keyboard.type("printf 'COPY%s\\n' ME-4217\n");
    await c.waitForTerminal(/^COPYME-4217\s*$/m);
    await c.app.evaluate(({ clipboard }) => clipboard.writeText("before"));

    const { row, col } = find(c, "COPYME-4217");
    const from = await cellCentre(c, col, row);
    // tmux selects up to the cell before the pointer, so the drag ends just past the text, as a
    // hand does.
    const to = await cellCentre(c, col + "COPYME-4217".length, row);
    await c.page.mouse.move(from.x, from.y);
    await c.page.mouse.down();
    await c.page.mouse.move(to.x, to.y, { steps: 8 });
    await c.page.mouse.up();

    let held = "";
    await until(
      () => `the clipboard to hold the dragged text (it holds ${JSON.stringify(held)})`,
      async () => {
        held = await readClipboard(c);
        return held === "COPYME-4217";
      },
    );
    await c.shot("drag-copied");
  } finally {
    await c.close();
  }
});

test("Shift-drag keeps a selection that Ctrl+Shift+C copies", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await c.page.keyboard.type("printf 'KEEP%s\\n' ME-8810\n");
    await c.waitForTerminal(/^KEEPME-8810\s*$/m);
    await c.app.evaluate(({ clipboard }) => clipboard.writeText("before"));

    const { row, col } = find(c, "KEEPME-8810");
    const from = await cellCentre(c, col, row);
    const to = await cellCentre(c, col + "KEEPME-8810".length, row);
    await c.page.keyboard.down("Shift");
    await c.page.mouse.move(from.x, from.y);
    await c.page.mouse.down();
    await c.page.mouse.move(to.x, to.y, { steps: 8 });
    await c.page.mouse.up();
    await c.page.keyboard.up("Shift");
    await sleep(300);
    assert.equal(await readClipboard(c), "before", "the Shift-drag went to tmux, which copied on release");
    await c.shot("shift-selection");

    await pressNativeKey(c.app, "Control+Shift+C");
    let held = "";
    await until(
      () => `Ctrl+Shift+C to copy the selection (the clipboard holds ${JSON.stringify(held)})`,
      async () => {
        held = (await readClipboard(c)).trim();
        return held === "KEEPME-8810";
      },
    );
  } finally {
    await c.close();
  }
});

test("the hidden tmux binds no mouse action that manages panes", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    const root = c.tmux(["list-keys", "-T", "root"]);
    for (const command of [
      "display-menu",
      "split-window",
      "new-pane",
      "new-window",
      "move-pane",
      "kill-pane",
      "respawn-pane",
      "swap-pane",
      "resize-pane",
    ])
      assert.ok(!root.includes(command), `the hidden tmux still binds ${command}:\n${root}`);
  } finally {
    await c.close();
  }
});

test("Ctrl-click on a URL opens it in the system browser, a plain click does not", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await c.app.evaluate(({ shell }) => {
      const opened = /** @type {string[]} */ ([]);
      /** @type {any} */ (globalThis).__opened = opened;
      shell.openExternal = async (url) => void opened.push(url);
    });
    const opened = () => c.app.evaluate(() => /** @type {any} */ (globalThis).__opened.slice());
    const url = "https://example.com/pr/4217";
    await focusTerminal(c.page);
    await c.page.keyboard.type(`printf '%s\\n' ${url}\n`);
    await c.waitForTerminal(/^https:\/\/example\.com\/pr\/4217\s*$/m);
    const { row, col } = find(c, url);
    const at = await cellCentre(c, col + 10, row);

    await c.page.mouse.move(at.x, at.y);
    await c.page.mouse.click(at.x, at.y);
    await sleep(500);
    assert.deepEqual(await opened(), [], "a plain click opened the link");

    await c.page.keyboard.down("Control");
    await c.page.mouse.move(at.x + 1, at.y);
    await c.page.mouse.click(at.x + 1, at.y);
    await c.page.keyboard.up("Control");
    await until("the link to open", async () => (await opened()).length > 0);
    assert.deepEqual(await opened(), [url]);
  } finally {
    await c.close();
  }
});
