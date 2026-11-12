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

/** Every line tmux draws in the pane. */
const screenLines = (/** @type {Cockpit} */ c) => c.tmux(["capture-pane", "-p", "-t", sessionOf(c)]).split("\n");

/** The pane's foreground program, as tmux reports it. */
const paneCommand = (/** @type {Cockpit} */ c) =>
  c.tmux(["display", "-p", "-t", sessionOf(c), "#{pane_current_command}"]).trim();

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
    // `cat -v` reads through the tty's canonical line discipline, which behaves the same under any
    // shell (the e2e shell is /bin/sh: bash on a laptop, dash on Ubuntu, which has no history to
    // recall). The bytes each key sends are visible in the echo and in what cat prints back.
    await c.page.keyboard.type("cat -v\n");
    await until("cat to be running", () => paneCommand(c) === "cat");
    await c.page.keyboard.type("ab");
    await until("the typed text to echo", () => lastLine(c).endsWith("ab"));

    // ArrowUp reaches the program: the tty echoes its escape sequence as ^[[A.
    await scrollUp(c);
    await c.page.keyboard.press("ArrowUp");
    assert.equal(inMode(c), "0");
    await until("the arrow's bytes in the echo", () => lastLine(c).endsWith("ab^[[A"));

    // Backspace reaches the tty: it erases the last byte typed (the A).
    await scrollUp(c);
    await c.page.keyboard.press("Backspace");
    assert.equal(inMode(c), "0");
    await until("Backspace to erase one character", () => lastLine(c).endsWith("ab^[["));

    // Enter ends the line: cat prints it back, so it appears twice (echo, then output).
    await scrollUp(c);
    await c.page.keyboard.press("Enter");
    assert.equal(inMode(c), "0");
    await until(
      "cat to print the edited line",
      () => screenLines(c).filter((l) => l.trimEnd() === "ab^[[").length >= 2,
    );
    await c.page.keyboard.press("Control+D");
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
