// Typing while scrolled up in a plain shell: the pane leaves copy-mode and the key reaches the shell.
//
// Acceptance criteria (issue #26):
//  - A printable key typed while scrolled up leaves copy-mode (#{pane_in_mode} 0) AND the whole
//    typed text reaches the shell (nothing lost, not even the first character).
//  - Ctrl+C typed while scrolled up leaves copy-mode AND interrupts the foreground program.
//  - Arrow, Backspace and Enter typed while scrolled up leave copy-mode AND reach the shell.
//  - Mouse behaviour is unchanged: a wheel-up scrolls (enters copy-mode), and a click inside the
//    pane does NOT leave copy-mode. Focus events are not keys.
//  - A program that has the alternate screen (read, vim, less) is unaffected: the wheel is
//    forwarded to it and the pane never enters copy-mode.

import assert from "node:assert/strict";
import { test } from "node:test";
import { openShell, sessionOf, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** Whether the session's active pane is in a mode (copy-mode), as tmux reports it. */
const inMode = (/** @type {Cockpit} */ c) => c.tmux(["display", "-p", "-t", sessionOf(c), "#{pane_in_mode}"]).trim();

/** The last non-empty line tmux draws in the pane (the live prompt when not scrolled). */
const lastLine = (/** @type {Cockpit} */ c) =>
  c
    .tmux(["capture-pane", "-p", "-t", sessionOf(c)])
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .at(-1) ?? "";

/** Wheels the focused pane up until tmux reports copy-mode. */
async function scrollUp(/** @type {Cockpit} */ c) {
  const box = await c.page.locator(".tabview.active .pane.focused .xterm-screen").first().boundingBox();
  assert.ok(box, "the focused pane has no terminal screen");
  await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await c.page.mouse.wheel(0, -400);
  await until("the pane to enter copy-mode", () => inMode(c) === "1");
}

/** Lets the pane's history fill so there is something to scroll back to. */
async function fillHistory(/** @type {Cockpit} */ c) {
  await c.page.keyboard.type("seq 1 300\n");
  await c.waitForTerminal(/^300\s*$/m);
}

test("a printable key typed while scrolled up reaches the shell and leaves copy-mode", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await fillHistory(c);
    await scrollUp(c);
    await c.page.keyboard.type("echo AFTER-SCROLL\n");
    await c.waitForTerminal(/^AFTER-SCROLL\s*$/m);
    assert.equal(inMode(c), "0");
    await c.shot("after-typing");
  } finally {
    await c.close();
  }
});

test("Ctrl+C typed while scrolled up interrupts the program and leaves copy-mode", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await fillHistory(c);
    await c.page.keyboard.type("sleep 30\n");
    await until(
      "sleep to be the foreground command",
      () => c.tmux(["display", "-p", "-t", sessionOf(c), "#{pane_current_command}"]).trim() === "sleep",
    );
    await scrollUp(c);
    await c.page.keyboard.press("Control+C");
    await c.waitForTerminal(/\^C/);
    assert.equal(inMode(c), "0");
    await c.page.keyboard.type("echo BACK-AT-PROMPT\n");
    await c.waitForTerminal(/^BACK-AT-PROMPT\s*$/m);
  } finally {
    await c.close();
  }
});

test("Arrow, Backspace and Enter typed while scrolled up reach the shell", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await c.page.keyboard.type("echo FIRST-CMD\n");
    await c.waitForTerminal(/^FIRST-CMD\s*$/m);

    // ArrowUp recalls the previous command into the live prompt.
    await scrollUp(c);
    await c.page.keyboard.press("ArrowUp");
    assert.equal(inMode(c), "0");
    await until("the recalled command on the prompt line", () => lastLine(c).endsWith("echo FIRST-CMD"));

    // Backspace removes its last character.
    const beforeBackspace = lastLine(c);
    await scrollUp(c);
    await c.page.keyboard.press("Backspace");
    assert.equal(inMode(c), "0");
    await until("the prompt line to lose one character", () => lastLine(c) === beforeBackspace.slice(0, -1));

    // Enter runs the edited line: "echo FIRST-CM" prints FIRST-CM.
    await scrollUp(c);
    await c.page.keyboard.press("Enter");
    assert.equal(inMode(c), "0");
    await c.waitForTerminal(/^FIRST-CM\s*$/m);
  } finally {
    await c.close();
  }
});

test("a click inside the pane does not leave copy-mode; the wheel still scrolls", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await fillHistory(c);
    await scrollUp(c);
    await scrollUp(c);
    const box = await c.page.locator(".tabview.active .pane.focused .xterm-screen").first().boundingBox();
    assert.ok(box, "the focused pane has no terminal screen");
    await c.page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    // A click is a focus-in and a mouse-down, neither of them a key: the pane stays scrolled.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(inMode(c), "1", "a click must not leave copy-mode");
    await c.shot("scrolled-up");
  } finally {
    await c.close();
  }
});

test("a program on the alternate screen gets the wheel and never enters copy-mode", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await c.page.keyboard.type("printf '\\033[?1049h'; read x\n");
    await until(
      "the alternate screen",
      () => c.tmux(["display", "-p", "-t", sessionOf(c), "#{alternate_on}"]).trim() === "1",
    );
    const box = await c.page.locator(".tabview.active .pane.focused .xterm-screen").first().boundingBox();
    assert.ok(box, "the focused pane has no terminal screen");
    await c.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await c.page.mouse.wheel(0, -400);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(inMode(c), "0", "the wheel is forwarded to the program, not copy-mode");
    await c.page.keyboard.type("x\n");
    await c.page.keyboard.type("echo DONE-ALT\n");
    await c.waitForTerminal(/^DONE-ALT\s*$/m);
  } finally {
    await c.close();
  }
});
