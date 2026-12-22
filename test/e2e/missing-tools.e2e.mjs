// The app on a machine where `cw` or `claude` is not installed (absent from PATH, not merely failing).
//
// Acceptance criteria:
//  - Without `cw` the Cockpit panel says "cw: unavailable" and terminals still open and work.
//  - Without `claude`, a saved layout waits 15 s for the Claude session list. Then the panes whose
//    source works come back, and a message at the top of the sidebar says why the others did not.
//    The stored layout is left as it was, so a later launch can restore them.
//  - The message shows with the workspace tree open and collapsed (390 px), is announced once, and
//    survives polls, launches and folding the tree. Only its "Dismiss restore message" button (reached
//    with the keyboard, at least 24x24) removes it; focus then moves to the next sidebar control.
//  - With the terminal list down too, the message names both.
//  - axe finds nothing in any of these states.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { test } from "node:test";
import { KEYS } from "../../public/core/store.js";
import { assertAccessible } from "./axe.mjs";
import { openShell, until } from "./flows.mjs";
import { focusTerminal, launchCockpit } from "./harness.mjs";
import { makeTempHome } from "./temp-home.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

const NOTICE =
  "some saved panes could not be restored because the Claude session list is unavailable; layout changes are not saved this session; the skipped panes are still saved, so restart the cockpit once the list is available to bring them back";
const NOTICE_BOTH = NOTICE.replace(
  "the Claude session list is",
  "the terminal list and the Claude session list are",
).replace("the list is", "both lists are");
const NO_CLAUDE = "spawn claude ENOENT";

const textOf = async (/** @type {Cockpit} */ c, /** @type {string} */ selector) =>
  (await c.page.locator(selector).textContent()) ?? "";
const notice = (/** @type {Cockpit} */ c) => c.page.locator("#restorenotice-text");
const dismissButton = (/** @type {Cockpit} */ c) =>
  c.page.getByRole("button", { name: "Dismiss restore message", exact: true });
const focusedId = (/** @type {Cockpit} */ c) => c.page.evaluate(() => document.activeElement?.id);
const storedLayout = (/** @type {Cockpit} */ c) =>
  c.page.evaluate((key) => localStorage.getItem(key) ?? "", KEYS.layout);

/** Lets at least one agents poll finish: only the failed poll's handler writes this text back. */
async function pollOnce(/** @type {Cockpit} */ c) {
  await c.page.locator("#err").evaluate((e) => {
    e.textContent = "";
  });
  await c.page.clock.fastForward(3000);
  await until("the next agents poll to fail", async () => (await textOf(c, "#err")).includes(NO_CLAUDE));
}

/** Every source has answered and the 15 s wait has not ended: no pane is back and nothing is said. */
async function assertStillWaiting(/** @type {Cockpit} */ c, /** @type {string} */ terminals) {
  await until("the agents poll to fail", async () => (await textOf(c, "#err")).includes(NO_CLAUDE));
  const root = '#treelist .noderow[data-path=""] .terminal-note';
  await until(
    `the root row to count ${terminals}`,
    async () => (await textOf(c, root)) === `${terminals} in this directory and subdirectories`,
  );
  assert.equal(await c.page.locator("#tabs .tab").count(), 0, "restore waits for the Claude session list");
  assert.equal(await notice(c).textContent(), "");
  assert.equal(await notice(c).getAttribute("role"), "alert");
  assert.notEqual(await notice(c).evaluate((e) => getComputedStyle(e).display), "none", "an alert region must exist");
  assert.equal(await c.page.locator("#restorenotice-dismiss").isVisible(), false);
}

/** The wait is over: the shell is back, the Claude pane is not, and the message says why. */
async function assertRestoredWithoutClaude(/** @type {Cockpit} */ c) {
  await until("the shell tab to return", async () => (await c.page.locator("#tabs .tab").count()) === 1);
  assert.equal(await c.page.locator(".pane").count(), 1, "the Claude pane is skipped");
  await assertNoticeShown(c);
  for (const sink of ["#treemsg", "#err"]) {
    assert.doesNotMatch(await textOf(c, sink), /could not be restored/, `${sink} does not repeat it`);
  }
}

async function assertNoticeShown(/** @type {Cockpit} */ c) {
  assert.equal(await notice(c).textContent(), NOTICE);
  assert.equal(await notice(c).isVisible(), true);
  assert.equal(await dismissButton(c).isVisible(), true);
}

async function assertNoticeGone(/** @type {Cockpit} */ c) {
  assert.equal(await notice(c).textContent(), "");
  assert.equal(await c.page.locator("#restorenotice-dismiss").isVisible(), false);
}

test("the harness's PATH without a tool keeps every other program, found as the shell would", () => {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-path-"));
  const saved = process.env.PATH;
  /** @type {string | undefined} */
  let home;
  try {
    const program = (/** @type {string} */ path, mode = 0o755) => {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), "#!/bin/sh\n", { mode });
    };
    program("one/cw");
    program("one/both");
    program("one/plain", 0o644);
    program("two/both");
    program("two/plain");
    process.env.PATH = ["one", "absent", "two"].map((name) => join(dir, name)).join(delimiter);
    const made = makeTempHome({ missing: ["cw"] });
    home = made.dir;
    assert.deepEqual(readdirSync(made.path).sort(), ["both", "plain"]);
    assert.equal(readlinkSync(join(made.path, "both")), join(dir, "one/both"), "the first directory wins");
    assert.equal(
      readlinkSync(join(made.path, "plain")),
      join(dir, "two/plain"),
      "a file that cannot run is passed over",
    );
    assert.equal(existsSync(join(made.stubs, "cw")), false);
    assert.equal(existsSync(join(made.stubs, "claude")), true);
  } finally {
    process.env.PATH = saved;
    rmSync(dir, { recursive: true, force: true });
    if (home) rmSync(home, { recursive: true, force: true });
  }
});

test("without cw the Cockpit panel says it is unavailable and terminals still work", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], missing: ["cw"] });
  try {
    // The tooltip carries the spawn error, which proves cw is absent rather than failing.
    let why = "";
    await until(
      () => `cw to be reported missing, its status says ${JSON.stringify(why)}`,
      async () => {
        why = (await c.page.locator("#cwstatus").getAttribute("title")) ?? "";
        return why.includes("spawn cw ENOENT");
      },
    );
    await c.page.locator("#cockpit > summary").click();
    assert.equal(await textOf(c, "#cwstatus"), "cw: unavailable");
    assert.equal(await c.page.locator("#cwstatus").isVisible(), true);
    await c.shot("cw-missing");
    await assertAccessible(c.page, "cw-missing");

    await openShell(c, "alpha");
    await focusTerminal(c.page);
    await c.page.keyboard.type("echo NO-CW-$((40 + 2))-OK\n");
    await c.waitForTerminal(/NO-CW-42-OK/);
  } finally {
    await c.close();
  }
});

test("without claude the other panes come back and a message stays until dismissed", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"], missing: ["claude"] });
  try {
    // A layout with a live shell and a Claude pane, as an earlier session would have saved it.
    await openShell(c, "alpha");
    await until("the layout to be saved", async () => (await storedLayout(c)) !== "");
    const layout = JSON.parse(await storedLayout(c));
    layout.tabs.push({ focus: null, root: { t: "p", k: "claude", id: "0123abcd", label: "saved claude" } });
    const stored = JSON.stringify(layout);
    await c.page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEYS.layout, stored]);
    await c.page.clock.install();

    // ---- the workspace tree open ----
    await c.page.reload();
    await notice(c).evaluate((e) => {
      e.dataset.writes = "0";
      new MutationObserver((records) => {
        e.dataset.writes = String(Number(e.dataset.writes) + records.length);
      }).observe(e, { childList: true });
    });
    await assertStillWaiting(c, "1 terminal");
    await c.page.clock.fastForward("00:16");
    await assertRestoredWithoutClaude(c);
    await pollOnce(c);
    await assertNoticeShown(c);

    await openShell(c, "alpha"); // a launch clears the tree's own message line
    await assertNoticeShown(c);
    assert.equal(await storedLayout(c), stored, "the stored layout keeps the pane that was skipped");

    await c.page.locator("#treecollapse").click();
    await assertNoticeShown(c);
    await c.page.locator("#treeopen").click();
    await assertNoticeShown(c);
    assert.equal(await notice(c).getAttribute("data-writes"), "1", "written, so announced, once");
    await c.shot("restore-notice-tree-open");
    await assertAccessible(c.page, "restore-notice");

    await c.page.locator("#treeconfig").focus();
    await c.page.keyboard.press("Shift+Tab");
    assert.equal(await dismissButton(c).evaluate((b) => b === document.activeElement), true, "a Tab stop");
    const box = await dismissButton(c).boundingBox();
    assert.ok(box && box.width >= 24 && box.height >= 24, `target size ${JSON.stringify(box)}`);
    await c.page.keyboard.press("Enter");
    await assertNoticeGone(c);
    assert.equal(await focusedId(c), "treeconfig");
    await pollOnce(c);
    await assertNoticeGone(c);

    // ---- collapsed, on a phone-sized window ----
    await c.page.evaluate((key) => localStorage.removeItem(key), KEYS.treeCollapsed);
    await c.page.setViewportSize({ width: 390, height: 844 });
    await c.page.reload();
    await until("the tree to start collapsed", () =>
      c.page.evaluate(() => document.body.classList.contains("tree-collapsed")),
    );
    await assertStillWaiting(c, "2 terminals");
    await c.page.clock.fastForward("00:16");
    await assertRestoredWithoutClaude(c);
    assert.equal(await c.page.locator("#tree").isVisible(), false);
    await pollOnce(c);
    await assertNoticeShown(c);
    await c.shot("restore-notice-collapsed");
    await assertAccessible(c.page, "restore-notice-collapsed");

    await dismissButton(c).click();
    await assertNoticeGone(c);
    assert.equal(await focusedId(c), "treeopen");
    await pollOnce(c);
    await assertNoticeGone(c);
    await c.shot("restore-notice-dismissed");

    // ---- the terminal list down as well: the message names both ----
    await c.page.route("**/api/terminals?*", (route) => route.abort());
    await c.page.reload();
    await until("both lists to have failed", async () => {
      const counts = await textOf(c, '#treelist .noderow[data-path=""] .terminal-note');
      return counts.startsWith("Terminal counts unavailable") && (await textOf(c, "#err")).includes(NO_CLAUDE);
    });
    await c.page.clock.fastForward("00:16");
    await until("the message to name both lists", async () => (await notice(c).textContent()) === NOTICE_BOTH);
  } finally {
    await c.close();
  }
});
