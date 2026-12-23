// Small user-level flows shared by e2e suites: waiting, and opening a shell tab in a workspace.

import assert from "node:assert/strict";

export const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @typedef {Awaited<ReturnType<typeof import("./harness.mjs").launchCockpit>>} Cockpit */

/**
 * The one tmux session's target (`=name:`). Each test opens exactly one shell, so there is one session.
 * @param {Cockpit} c
 */
export function sessionOf(c) {
  const names = c.tmux(["list-sessions", "-F", "#{session_name}"]).split("\n").filter(Boolean);
  assert.equal(names.length, 1, `expected one tmux session, got ${names.join(", ")}`);
  return `=${names[0]}:`;
}

/**
 * Polls until `check` returns a truthy value (or throws on timeout with `what`). The default allows for
 * a busy machine: files run in parallel. A wait whose length is the assertion passes its own `ms`.
 */
export async function until(
  /** @type {string | (() => string)} */ what,
  /** @type {() => unknown | Promise<unknown>} */ check,
  ms = 30_000,
) {
  const deadline = Date.now() + ms;
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${typeof what === "function" ? what() : what}`);
    await sleep(100);
  }
}

/**
 * Waits until the focused pane's terminal has drawn output (the shell's prompt). The page drops
 * input typed before its WebSocket is open, and a socket delivers output only once it is open, so
 * "the terminal shows something" is the observable that typing will now reach the shell.
 */
export async function waitForPrompt(/** @type {Cockpit} */ c) {
  await until("the shell's prompt to appear in the terminal", () =>
    c.page.evaluate(
      () => (document.querySelector(".tabview.active .pane.focused .xterm-rows")?.textContent ?? "").trim() !== "",
    ),
  );
}

/** Opens a shell in the workspace directory `dir` (double-click its tree row) and waits for its tab. */
export async function openShell(/** @type {Cockpit} */ c, /** @type {string} */ dir) {
  const before = await c.page.locator("#tabs .tab").count();
  // Match the row's name, not its text: rows also carry a screen-reader description.
  const row = c.page.locator("#treelist .noderow").filter({ has: c.page.locator(".nname", { hasText: dir }) });
  await row.locator(".node").dblclick();
  await until(`tab for ${dir}`, async () => (await c.page.locator("#tabs .tab").count()) > before);
  await c.page.locator(".tabview.active .pane.focused .xterm").first().waitFor();
  await waitForPrompt(c);
}

/**
 * Opens the Squad board in a new tab through the "+" menu, as a user would with a pointer, and waits
 * for its canvas. (`revealBoard` in board-parity-kit.mjs is the keyboard-shortcut route.)
 */
export async function openBoard(/** @type {Cockpit} */ c) {
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await c.page.locator(".squad-board canvas").waitFor();
}
