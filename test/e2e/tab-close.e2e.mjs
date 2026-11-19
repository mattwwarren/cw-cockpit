// Closing a tab ends its terminals (UX-CONVENTIONS.md "Tabs").
//
// Acceptance criteria:
//  - Closing a tab whose shell is idle ends its terminal without asking, and no other tab's.
//  - Closing a tab with something running names it and asks; the safe answer has focus. Keep tab (or Esc)
//    leaves the tab and the process alone, Close tab ends the session. A second close while the question
//    is open asks nothing more.
//  - When the cockpit cannot check, it asks anyway.
//  - When a terminal cannot be ended the tab stays, with the reason shown, and closing again works.
//    A terminal that is already gone counts as ended.

import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { openShell, sessionOf, sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const sessions = (/** @type {Cockpit} */ c) => {
  try {
    return c.tmux(["list-sessions", "-F", "#{session_name}"]).split("\n").filter(Boolean);
  } catch {
    return []; // the last session took the tmux server with it
  }
};
const tabs = (/** @type {Cockpit} */ c) => c.page.locator("#tabs .tab");
const closeButton = (/** @type {Cockpit} */ c) => c.page.locator("#tabs .tab .x").first();
const isPath = (/** @type {string} */ path) => (/** @type {URL} */ url) => url.pathname === path;

/** Opens a shell and starts `sleep 300` in it, waiting until it is the foreground command. */
async function busyShell(/** @type {Cockpit} */ c) {
  await openShell(c, "ws-a");
  await focusTerminal(c.page);
  await c.page.keyboard.type("sleep 300");
  await c.page.keyboard.press("Enter");
  const target = sessionOf(c);
  await until("sleep to be the foreground command", () =>
    c.tmux(["list-panes", "-t", target, "-F", "#{pane_current_command}"]).includes("sleep"),
  );
}

test("closing a tab with an idle shell ends its terminal without asking, and only that tab's", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b"] });
  try {
    await openShell(c, "ws-a");
    const [first] = sessions(c);
    await openShell(c, "ws-b");
    const second = sessions(c).find((name) => name !== first);
    await c.page.locator("#tabs .tab").first().click();
    const checked = c.page.waitForResponse((r) => isPath("/api/terminals/activity")(new URL(r.url())));
    await closeButton(c).click();
    await checked;
    assert.equal(await c.page.getByRole("dialog").count(), 0, "an idle shell asks nothing");
    await until("the tab to close", async () => (await tabs(c).count()) === 1);
    await until("its session to end", () => !sessions(c).includes(first ?? ""));
    assert.deepEqual(sessions(c), [second], "the other tab's terminal still runs");
  } finally {
    await c.close();
  }
});

test("closing a tab with a running process warns first", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a"] });
  try {
    await busyShell(c);
    let kills = 0;
    let checks = 0;
    c.page.on("request", (r) => {
      if (isPath("/api/terminals/kill")(new URL(r.url()))) kills++;
      if (isPath("/api/terminals/activity")(new URL(r.url()))) checks++;
    });
    const inTerminal = () => c.page.evaluate(() => document.activeElement?.classList.contains("xterm-helper-textarea"));
    assert.ok(await inTerminal(), "the terminal has focus before the close");

    await c.page.keyboard.press("Control+Shift+W");
    const dialog = c.page.getByRole("dialog");
    await dialog.waitFor();
    assert.match((await dialog.textContent()) ?? "", /sleep/, "the warning names what is running");
    const keep = dialog.getByRole("button", { name: "Keep tab" });
    assert.ok(await keep.evaluate((b) => b === document.activeElement), "the safe answer has focus");
    await assertAccessible(c.page, "tab-close-warning");
    await c.shot("close-warning");
    await closeButton(c).dispatchEvent("click"); // a second close while it asks
    await sleep(500); // time for a second check and question, were there one
    assert.equal(checks, 1, "the second close checks nothing");
    assert.equal(await dialog.count(), 1, "one question, not two");

    await c.page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.ok(await inTerminal(), "focus goes back to the terminal");
    assert.equal(await tabs(c).count(), 1, "Esc keeps the tab");
    assert.equal(sessions(c).length, 1, "Esc keeps the process");

    await closeButton(c).click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Keep tab" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(sessions(c).length, 1, "Keep tab keeps the process");
    assert.equal(kills, 0, "nothing was ended");

    await tabs(c).first().click({ button: "middle" });
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "Close tab" }).click();
    await until("the tab to close", async () => (await tabs(c).count()) === 0);
    await until("the session to end", () => sessions(c).length === 0);
    assert.equal(kills, 1);
  } finally {
    await c.close();
  }
});

test("when the cockpit cannot check what runs, it asks anyway", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a"] });
  try {
    await openShell(c, "ws-a");
    await c.page.route(isPath("/api/terminals/activity"), (route) => route.abort());
    await closeButton(c).click();
    const dialog = c.page.getByRole("dialog");
    await dialog.waitFor();
    assert.match((await dialog.textContent()) ?? "", /could not check/);
    await c.shot("close-unchecked");
    await dialog.getByRole("button", { name: "Keep tab" }).click();
    await dialog.waitFor({ state: "detached" });
    assert.equal(sessions(c).length, 1, "Keep tab keeps the terminal");
    await closeButton(c).click();
    await dialog.getByRole("button", { name: "Close tab" }).click();
    await until("the session to end", () => sessions(c).length === 0);
  } finally {
    await c.close();
  }
});

test("a terminal that cannot be ended keeps the tab and says why; one already gone counts as ended", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a"] });
  try {
    await openShell(c, "ws-a");
    const kill = isPath("/api/terminals/kill");
    const failing = (route) =>
      route.fulfill({ status: 500, contentType: "application/json", body: '{"error":"tmux timed out"}' });
    await c.page.route(kill, failing);
    await closeButton(c).click();
    await until("the reason to be shown", async () =>
      /tmux timed out\. Its terminals are still running/.test((await c.page.locator("#treemsg").textContent()) ?? ""),
    );
    assert.equal(await tabs(c).count(), 1, "the tab stays");
    assert.equal(sessions(c).length, 1, "the terminal still runs");
    await c.shot("close-failed");

    // Already gone: the kill answers 404 and the tab closes.
    await c.page.unroute(kill, failing);
    await c.page.route(kill, (route) =>
      route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"no such session"}' }),
    );
    await closeButton(c).click();
    await until("the tab to close", async () => (await tabs(c).count()) === 0);
  } finally {
    await c.close();
  }
});
