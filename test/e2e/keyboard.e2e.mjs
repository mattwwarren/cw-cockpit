// Keyboard shortcuts while a terminal has focus (UX-CONVENTIONS.md "Keyboard").
//
// Acceptance criteria:
//  - Ctrl+Tab / Ctrl+Shift+Tab / Ctrl+PageDown / Ctrl+PageUp cycle tabs in strip order, wrapping.
//  - Ctrl+1..8 jump to tab N, Ctrl+9 to the last tab.
//  - None of those keys reaches the terminal (proved with `stty raw; cat -vT`, which prints every
//    byte the terminal receives as visible text such as ^I).
//  - Keys that are not shortcuts still reach the terminal (Tab prints ^I, typing runs commands).
//  - Ctrl+Q quits the app and Ctrl+Alt+R relaunches it, while a terminal is focused.
//  - Ctrl+= / Ctrl+- / Ctrl+0 zoom, Ctrl+Shift+V pastes into the terminal.
//
// Two ways to press a key. App-scope shortcuts (tabs) go through Playwright's page.keyboard.
// Main-scope shortcuts (quit, restart, zoom, paste) are handled in the Electron main process by
// before-input-event, which CDP-dispatched keys never reach (verified: the event does not fire),
// so those are sent with webContents.sendInputEvent (pressNativeKey), which enters as real input.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { openShell, sessionOf, sleep, until } from "./flows.mjs";
import { focusTerminal, launchCockpit, pressNativeKey } from "./harness.mjs";
import { carets, resendCount, screen, startByteViewer, typeUntilSeen } from "./terminal-byte-viewer.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/** Index of the active tab in the strip's display order. */
const activeIndex = (/** @type {Cockpit} */ c) =>
  c.page.evaluate(() => [...document.querySelectorAll("#tabs .tab")].findIndex((t) => t.classList.contains("active")));

const expectActive = (/** @type {Cockpit} */ c, /** @type {number} */ index, /** @type {string} */ after) =>
  until(`${after} to activate tab ${index + 1}`, async () => (await activeIndex(c)) === index);

/** The tmux session whose shell runs in the workspace directory `dir`. */
function sessionIn(/** @type {Cockpit} */ c, /** @type {string} */ dir) {
  const rows = c.tmux(["list-panes", "-a", "-F", "#{session_name}\t#{pane_current_path}"]).split("\n");
  const row = rows.map((r) => r.split("\t")).find(([, path]) => path?.endsWith(`/${dir}`));
  if (!row?.[0]) throw new Error(`no tmux session in ${dir}: ${rows.join(" | ")}`);
  return row[0];
}
// Input has been seen to go missing after a Ctrl+Tab at a rate of at most one per run. One resend is
// tolerated; more means the loss got worse and the suite fails (see the `after` hook below).
const MAX_RESENDS_PER_RUN = 1;

after(() => {
  assert.ok(
    resendCount() <= MAX_RESENDS_PER_RUN,
    `${resendCount()} input resends in one run (allowed ${MAX_RESENDS_PER_RUN}): terminal input loss is getting worse`,
  );
});

test("tab shortcuts work while a terminal has focus and never reach the terminal", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
  try {
    await openShell(c, "alpha");
    await openShell(c, "beta");
    const [one, two] = [sessionIn(c, "alpha"), sessionIn(c, "beta")];
    assert.equal(await activeIndex(c), 1, "the second tab opens active");

    await c.page.locator("#tabs .tab").first().locator(".tabmain").click();
    await expectActive(c, 0, "clicking the first tab");
    await startByteViewer(c, one);

    // The detector works: Tab is not a shortcut, so it reaches the terminal and is printed.
    await c.page.keyboard.press("Tab");
    await until(
      () => `Tab to reach the terminal as ^I; screen was:\n${screen(c, one)}`,
      () => screen(c, one).includes("^I"),
    );
    const base = carets(screen(c, one));

    await c.page.keyboard.press("Control+Tab");
    await expectActive(c, 1, "Ctrl+Tab");
    await startByteViewer(c, two);
    assert.equal(carets(screen(c, two)), 0);

    await c.page.keyboard.press("Control+Shift+Tab");
    await expectActive(c, 0, "Ctrl+Shift+Tab");
    await c.page.keyboard.press("Control+PageDown");
    await expectActive(c, 1, "Ctrl+PageDown");
    await c.page.keyboard.press("Control+PageDown");
    await expectActive(c, 0, "Ctrl+PageDown (wraps)");
    await c.page.keyboard.press("Control+PageUp");
    await expectActive(c, 1, "Ctrl+PageUp (wraps)");
    await c.page.keyboard.press("Control+1");
    await expectActive(c, 0, "Ctrl+1");
    await c.page.keyboard.press("Control+9");
    await expectActive(c, 1, "Ctrl+9 (last tab)");
    await c.page.keyboard.press("Control+8");
    assert.equal(await activeIndex(c), 1, "Ctrl+8 with two tabs changes nothing");
    await c.page.keyboard.press("Control+1");
    await expectActive(c, 0, "Ctrl+1");
    await c.shot("tab-switched");

    // Nothing leaked: each terminal's input is a FIFO, so once a sentinel typed AFTER the shortcuts has
    // been echoed, any byte a shortcut leaked earlier has been echoed too. (Tabs are changed by click:
    // a click is not a shortcut and cannot add carets.)
    await c.page.locator("#tabs .tab").nth(1).locator(".tabmain").click();
    await expectActive(c, 1, "clicking the second tab");
    await typeUntilSeen(c, two, "sentinel-two", /sentinel-two/);
    await c.page.locator("#tabs .tab").first().locator(".tabmain").click();
    await expectActive(c, 0, "clicking the first tab");
    await typeUntilSeen(c, one, "sentinel-one", /sentinel-one/);
    assert.equal(carets(screen(c, one)), base, `terminal 1 received a shortcut:\n${screen(c, one)}`);
    assert.equal(carets(screen(c, two)), 0, `terminal 2 received a shortcut:\n${screen(c, two)}`);

    // Back to a normal shell: Ctrl+C is not a shortcut, so it reaches cat and ends it.
    await c.page.keyboard.press("Control+c");
    await c.page.keyboard.type("echo ok");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^ok$/m);
  } finally {
    await c.close();
  }
});

test("Show squad board shortcut leaves no bytes in a focused terminal", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    const session = sessionOf(c).slice(1, -1);
    await startByteViewer(c, session, "board-pane.e2e");
    await c.page.keyboard.press("Tab");
    await until("positive-control Tab appears as ^I", async () => screen(c, session).includes("^I"));
    const baseline = carets(screen(c, session));

    await c.page.keyboard.press("Control+Shift+O");
    await c.page.locator(".squad-board").waitFor();
    await c.page.locator("#tabs .tab").first().locator(".tabmain").click();
    await focusTerminal(c.page);
    await typeUntilSeen(c, session, "board-shortcut-sentinel", /board-shortcut-sentinel/, { suite: "board-pane.e2e" });
    assert.equal(carets(screen(c, session)), baseline, `Show squad board leaked input:\n${screen(c, session)}`);

    await c.page.keyboard.press("Control+c");
    await c.page.keyboard.type("echo board-shell-ok");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^board-shell-ok$/m);
  } finally {
    await c.close();
  }
});

test("Ctrl+Tab walks the strip's display order, including folded groups", async () => {
  const c = await launchCockpit({ workspaceDirs: ["ws-a", "ws-b", "ws-c"] });
  try {
    // Created a1, b1, a2, c1: the strip groups by workspace, so it shows a1 a2 | b1 | c1.
    // Tag each tab with its creation number so the visit order can be read back.
    for (const [created, dir] of ["ws-a", "ws-b", "ws-a", "ws-c"].entries()) {
      await openShell(c, dir);
      await c.page.evaluate((n) => {
        const tab = document.querySelector("#tabs .tab.active");
        if (tab) tab.setAttribute("data-created", String(n));
      }, created);
    }
    const strip = () =>
      c.page.evaluate(() =>
        [...document.querySelectorAll("#tabs .tab")].map((t) => Number(t.getAttribute("data-created"))),
      );
    const activeCreated = () =>
      c.page.evaluate(() => Number(document.querySelector("#tabs .tab.active")?.getAttribute("data-created")));
    assert.deepEqual(await strip(), [0, 2, 1, 3], "strip order differs from creation order");

    // Set the layout by hand (ws-a open; ws-b and ws-c folded: their tabs are hidden but still part
    // of the walk). Nothing folds a group on its own, so every group starts open.
    const unfolded = () =>
      c.page.evaluate(() =>
        [...document.querySelectorAll("#tabs .tabgroup:not(.collapsed) .tabgroup-toggle")]
          .map((b) => b.getAttribute("title")?.split("/").pop() ?? "")
          .sort()
          .join(),
      );
    assert.equal(await unfolded(), "ws-a,ws-b,ws-c", "every group starts open");
    for (const dir of ["ws-b", "ws-c"]) await c.page.locator(`.tabgroup-toggle[title$="/${dir}"]`).click();
    await until("ws-a to be the only open group", async () => (await unfolded()) === "ws-a");
    assert.equal(await c.page.locator("#tabs .tab:visible").count(), 2, "only ws-a's tabs are visible");
    await c.shot("folded-groups");

    await c.page.locator("#tabs .tab[data-created='0'] .tabmain").click();
    await expectActive(c, 0, "clicking the first tab");
    const forward = [];
    for (let i = 0; i < 4; i++) {
      await c.page.keyboard.press("Control+Tab");
      await until(
        `Ctrl+Tab #${i + 1} to change the tab`,
        async () => (await activeCreated()) !== (forward.at(-1) ?? 0),
      );
      forward.push(await activeCreated());
    }
    assert.deepEqual(forward, [2, 1, 3, 0], "Ctrl+Tab visits a2, b1, c1 (folded groups included), then wraps to a1");

    const backward = [];
    for (let i = 0; i < 4; i++) {
      await c.page.keyboard.press("Control+Shift+Tab");
      await until(
        `Ctrl+Shift+Tab #${i + 1} to change the tab`,
        async () => (await activeCreated()) !== (backward.at(-1) ?? 0),
      );
      backward.push(await activeCreated());
    }
    assert.deepEqual(backward, [3, 1, 2, 0], "Ctrl+Shift+Tab walks the same order backwards");
    await c.page.keyboard.press("Control+3");
    await until("Ctrl+3 to select the third tab in strip order", async () => (await activeCreated()) === 1);
  } finally {
    await c.close();
  }
});

test("zoom and paste shortcuts work from the terminal", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    const zoom = () =>
      c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.webContents.getZoomLevel());
    await focusTerminal(c.page);
    await pressNativeKey(c.app, "Control+=");
    await until("Ctrl+= to zoom in", async () => ((await zoom()) ?? 0) > 0);
    await pressNativeKey(c.app, "Control+-");
    await until("Ctrl+- to zoom back out", async () => (await zoom()) === 0);
    await pressNativeKey(c.app, "Control+-");
    await until("Ctrl+- to zoom out", async () => ((await zoom()) ?? 0) < 0);
    await pressNativeKey(c.app, "Control+0");
    await until("Ctrl+0 to reset zoom", async () => (await zoom()) === 0);
    // Alternates: Ctrl++ (Shift+=), the unshifted + key / numpad +, and the numpad - and 0.
    await pressNativeKey(c.app, "Control+Shift+=");
    await until("Ctrl+Shift+= to zoom in", async () => ((await zoom()) ?? 0) > 0);
    await pressNativeKey(c.app, "Control+numsub");
    await until("Ctrl+NumpadSubtract to zoom out", async () => (await zoom()) === 0);
    await pressNativeKey(c.app, "Control+numadd");
    await until("Ctrl+NumpadAdd to zoom in", async () => ((await zoom()) ?? 0) > 0);
    await pressNativeKey(c.app, "Control+num0");
    await until("Ctrl+Numpad0 to reset zoom", async () => (await zoom()) === 0);

    await c.app.evaluate(({ clipboard }) => clipboard.writeText("pasted-from-clipboard"));
    await pressNativeKey(c.app, "Control+Shift+V");
    await c.waitForTerminal(/pasted-from-clipboard/);
  } finally {
    await c.close();
  }
});

test("Ctrl+Alt+R relaunches the cockpit while a terminal has focus", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    // Stub relaunch so the test process does not spawn an orphan app; the call is reported on stdout.
    await c.app.evaluate(({ app }) => {
      app.relaunch = () => void process.stdout.write("COCKPIT-TEST-RELAUNCH\n");
    });
    const output = /** @type {string[]} */ ([]);
    c.app.process().stdout?.on("data", (chunk) => void output.push(String(chunk)));
    const closed = new Promise((resolve) => c.app.process().once("exit", resolve));
    await focusTerminal(c.page);
    await pressNativeKey(c.app, "Control+Alt+R");
    await until("app.relaunch to be called", () => output.join("").includes("COCKPIT-TEST-RELAUNCH"), 5000);
    await Promise.race([closed, sleep(5000).then(() => Promise.reject(new Error("the app did not quit")))]);
  } finally {
    await c.close();
  }
});

test("Ctrl+Q quits the app while a terminal has focus", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  try {
    await openShell(c, "alpha");
    const closed = new Promise((resolve) => c.app.process().once("exit", resolve));
    await focusTerminal(c.page);
    await pressNativeKey(c.app, "Control+Q");
    await Promise.race([closed, sleep(5000).then(() => Promise.reject(new Error("Ctrl+Q did not quit the app")))]);
  } finally {
    await c.close();
  }
});
