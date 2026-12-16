// Squad board pane acceptance flow.
// - The + menu opens one board pane, and repeated Show squad board focuses that same pane.
// - A no-data response stays explicit, the pane uses keyboard focus, and the menu action is accessible.
// - A selected row exposes each fact once, and narrow outage banners stay inside the viewport.
// - Both draws of the shell-disabled LAN menu offer Squad board, and touch opens the board after redraw.
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import {
  assertVisibleBoardBanner,
  boardListenerCounts,
  closeBoardDuringHeldPoll,
  exercisePhoneBoardMenu,
  exercisePreviewSuccessorFocus,
  holdNextResponse,
  installBoardListenerProbe,
  waitForBoardClosed,
} from "./board-kit.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo, paneKeys, tabInfo } from "./pane-kit.mjs";

let c;
beforeEach(async () => {
  c = await launchCockpit({ workspaceDirs: ["alpha"], launchers: [{ id: "sh", label: "Shell", command: null }] });
});
afterEach(async () => {
  await c?.close();
});

test("new-tab menu and app shortcut reveal one focused Squad board", async () => {
  let response = cwResponse(board());
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  await pane.waitFor();
  await pane.getByText("No active tickets.", { exact: true }).waitFor();
  assert.equal(await c.page.locator(".squad-board").count(), 1);
  await c.shot("board-healthy-empty");
  await assertAccessible(c.page, "squad-board");
  await c.page.keyboard.press("Control+Shift+O");
  assert.equal(await c.page.locator(".squad-board").count(), 1);
  assert.equal(await c.page.evaluate(() => document.activeElement?.closest(".squad-board") !== null), true);

  response = cwResponse(board({ sequence: 2, tickets: [ticket({ ticketId: "64", client: "alpha" })] }));
  const row = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.waitFor();
  await row.focus();
  await c.page.keyboard.press("Enter");
  await until("the selected ticket disclosure", async () => (await row.getAttribute("aria-expanded")) === "true");
  for (const field of [".board-condition", ".board-attention", ".board-wait", ".board-attempts"])
    assert.equal(await row.locator(field).count(), 1, `${field} appears once in the row button`);
  assert.equal(await pane.getByText("Attempts", { exact: true }).count(), 1);
  await c.shot("board-selected-ticket");
  await c.page.keyboard.press("Control+Shift+O");
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  for (const field of [".board-condition", ".board-attention", ".board-wait", ".board-attempts"])
    assert.equal(await row.locator(field).count(), 1, `${field} remains singular after reveal`);
  assert.equal(await c.page.evaluate(() => document.activeElement?.classList.contains("board-row")), true);

  await c.page.setViewportSize({ width: 390, height: 844 });
  const cdp = await c.page.context().newCDPSession(c.page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await assertAccessible(c.page, "squad-board-phone");
  await c.shot("board-selected-ticket-phone");
  assert.equal(
    await c.page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
    true,
  );
  const bounds = await row.boundingBox();
  assert.ok(bounds && bounds.width >= 24 && bounds.height >= 24);
  const touchTap = async () => {
    const box = await row.boundingBox();
    assert.ok(box);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  await touchTap();
  assert.equal(await row.getAttribute("aria-expanded"), "false");
  await touchTap();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.detach();
  await c.page.unroute("**/api/cw*");
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ status: 502, contentType: "application/json", body: "{}" }),
  );
  await assertVisibleBoardBanner(pane, /Disconnected:/);
  await assertAccessible(c.page, "board-disconnected");
  await c.shot("board-disconnected");
  const partial = board({ sequence: 3, tickets: [ticket({ ticketId: "64", client: "alpha" })], freshness: "retained" });
  partial.roster.state = "retained";
  for (const name of ["tasks", "peek"])
    Object.assign(partial.sources[name], { ok: false, error: `${name} temporarily unavailable`, stale: true });
  response = cwResponse(partial);
  await c.page.unroute("**/api/cw*");
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await assertVisibleBoardBanner(pane, /Partial data.*Showing last known tickets/);
  await assertAccessible(c.page, "board-partial-retained");
  await c.shot("board-partial-retained");
  response = cwResponse(board({ sequence: 4, tickets: [ticket({ ticketId: "64", client: "alpha" })] }));
  await until("healthy board recovery", async () => {
    const banner = pane.locator(".board-banner");
    return banner.evaluate((el) => el.hidden);
  });
  await assertAccessible(c.page, "board-recovered");
  await c.shot("board-recovered");
});

test("the same selected board pane moves to a tab, swaps with its neighbor, and reveals in place", async () => {
  const response = cwResponse(board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] }));
  try {
    await openShell(c, "alpha");
  } catch (error) {
    await c.shot("board-move-setup-failed");
    throw error;
  }
  const terminalKey = (await paneKeys(c, 0))[0];
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const boardPane = c.page.locator(".squad-board");
  const row = boardPane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.waitFor();
  await row.click();
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  await boardPane.evaluate((el) => {
    el.dataset.identity = "same-board-node";
  });
  await c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const pane = state.panes.get("board:main");
    Reflect.set(window, "__originalBoardPane", pane);
    Reflect.set(window, "__originalBoardNode", pane.node);
    Reflect.set(window, "__originalBoardController", pane.getSnapshot);
  });

  await boardPane.locator(".movebtn").click();
  await c.page.locator("#menu:not([hidden])").waitFor({ timeout: 3000 });
  const menuLabels = await c.page.locator("#menu [role='menuitem']").allTextContents();
  assert.equal(menuLabels.length, 2, `menu items: ${menuLabels.join(" | ")}`);
  assert.match((await c.page.locator("#menu .section").textContent()) ?? "", /Move to tab/);
  await c.page.locator("#menu [role='menuitem']").last().click();
  await until(
    "board moves into the shell tab",
    async () =>
      (await paneInfo(c, "board:main")).tab >= 0 &&
      (await tabInfo(c, (await paneInfo(c, "board:main")).tab)).keys.length === 2,
  );
  let owner = await paneInfo(c, "board:main");
  assert.deepEqual(await paneKeys(c, owner.tab), [terminalKey, "board:main"]);
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal((await tabInfo(c, owner.tab)).focus, "board:main");
  assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  assert.equal(await boardPane.evaluate((el) => el.classList.contains("focused")), true);

  await boardPane.locator(".movebtn").click();
  await c.page.locator("#menu:not([hidden])").waitFor();
  assert.match((await c.page.locator("#menu .section").last().textContent()) ?? "", /Swap with/);
  await c.page.locator("#menu [role='menuitem']").last().click();
  owner = await paneInfo(c, "board:main");
  assert.deepEqual(await paneKeys(c, owner.tab), ["board:main", terminalKey]);
  assert.equal(await row.getAttribute("aria-expanded"), "true");
  assert.equal(await c.page.locator(".squad-board").getAttribute("data-identity"), "same-board-node");
  assert.equal((await tabInfo(c, owner.tab)).focus, "board:main");
  assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  assert.equal(await boardPane.evaluate((el) => el.classList.contains("focused")), true);
  assert.equal(
    await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const pane = state.panes.get("board:main");
      return (
        pane === Reflect.get(window, "__originalBoardPane") &&
        pane.node === Reflect.get(window, "__originalBoardNode") &&
        pane.getSnapshot === Reflect.get(window, "__originalBoardController") &&
        pane.el === document.querySelector(".squad-board")
      );
    }),
    true,
  );

  await c.page.locator(".tabview.active .pane:not(.squad-board) .phead").click();
  await c.page.keyboard.press("Control+Shift+O");
  assert.equal((await paneInfo(c, "board:main")).tab, owner.tab);
  assert.equal(
    await c.page.evaluate(() => document.activeElement?.closest(".board-row")?.getAttribute("aria-expanded")),
    "true",
  );
  assert.equal(await c.page.locator(".squad-board").count(), 1);
});

test("launcher redraw cannot steal focus after Show squad board dismisses the menu", async () => {
  const gate = holdNextResponse(c.page, "**/api/launchers*", (body) => {
    if (Array.isArray(body.launchers) && body.launchers[0]) body.launchers[0].label = "Changed launcher";
    return body;
  });
  await c.page.evaluate(() => {
    Reflect.set(window, "__boardFocusTrace", /** @type {EventTarget[]} */ ([]));
    document.addEventListener(
      "focusin",
      (event) => /** @type {EventTarget[]} */ (Reflect.get(window, "__boardFocusTrace")).push(event.target),
      true,
    );
  });
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).waitFor();
  await gate.arrived();
  await c.page.evaluate(() => Reflect.set(window, "__boardFocusTrace", /** @type {EventTarget[]} */ ([])));
  await c.page.keyboard.press("Control+Shift+O");
  const heading = c.page.locator(".squad-board h2");
  await heading.waitFor();
  assert.equal(await c.page.locator("#menu").isVisible(), false);
  assert.equal(await heading.evaluate((el) => el === document.activeElement), true);
  assert.equal(
    await c.page.evaluate(() =>
      /** @type {EventTarget[]} */ (Reflect.get(window, "__boardFocusTrace")).some(
        (el) => el === document.querySelector("#addtab"),
      ),
    ),
    false,
  );
  gate.release();
  await until("changed launcher response commits", async () =>
    c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return state.launchInfo.launchers.some((item) => item.label === "Changed launcher");
    }),
  );
  assert.equal(await c.page.locator("#menu").isVisible(), false);
  assert.equal(await heading.evaluate((el) => el === document.activeElement), true);
  assert.equal(
    await c.page.evaluate(() =>
      /** @type {EventTarget[]} */ (Reflect.get(window, "__boardFocusTrace")).some(
        (el) => el instanceof HTMLElement && el.closest("#menu"),
      ),
    ),
    false,
  );
  gate.remove();
});

test("a show queued before restore adopts the saved board and disposal releases its listeners", async () => {
  await installBoardListenerProbe(c.page);
  await c.page.evaluate(() => {
    localStorage.setItem(
      "cockpit.layout.v1",
      JSON.stringify({ v: 1, active: 0, tabs: [{ focus: "board:main", root: { t: "p", k: "board", id: "main" } }] }),
    );
  });
  const agentsGate = holdNextResponse(c.page, "**/api/agents*", (body) => body);
  await c.page.reload();
  await c.page.locator("#treelist .noderow").first().waitFor();
  await agentsGate.arrived();
  await c.page.locator("#addtab").click();
  await c.page.keyboard.press("Control+Shift+O");
  assert.equal(await c.page.locator(".squad-board").count(), 0, "show queues until restoration completes");
  agentsGate.release();
  const pane = c.page.locator(".squad-board");
  await pane.waitFor();
  await until("restore and queued show focus the saved board", async () =>
    c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return state.restored && state.panes.has("board:main") && state.tabList.length === 1;
    }),
  );
  assert.equal(await c.page.locator(".squad-board").count(), 1);
  assert.equal(await c.page.evaluate(() => document.activeElement?.closest(".squad-board") !== null), true);
  const beforeClose = await boardListenerCounts(c.page);
  assert.equal(beforeClose.active, 2);
  await pane.getByRole("button", { name: "Close Squad board" }).click();
  const afterClose = await waitForBoardClosed(c.page);
  assert.equal(afterClose.active, 0);
  assert.equal(afterClose.removed - beforeClose.removed, 2);
  await c.page.keyboard.press("Control+Shift+O");
  await pane.waitFor();
  const reopened = await boardListenerCounts(c.page);
  assert.equal(reopened.active, 2);
  assert.equal(reopened.added - afterClose.added, 2);
  await closeBoardDuringHeldPoll(c);
  agentsGate.remove();
});

test("phone touch menu keeps Squad board available on the shell-disabled LAN companion", async () => {
  const response = cwResponse(
    board({ tickets: [ticket({ ticketId: "64", client: "alpha" }), ticket({ ticketId: "65", client: "beta" })] }),
  );
  await exercisePhoneBoardMenu(c, response, assertAccessible);
});

test("keyboard close focuses the preview successor at the same and final tab positions", async () => {
  await exercisePreviewSuccessorFocus(c);
});

test("closing the last board tab through its tab control focuses New Tab", async () => {
  await c.page.keyboard.press("Control+Shift+O");
  await c.page.locator(".squad-board").waitFor();
  await c.page.locator("#tabs .tab .x[aria-label='close tab Squad board']").click();
  await until("tab close removes the final board", async () => (await c.page.locator(".squad-board").count()) === 0);
  assert.equal(await c.page.evaluate(() => document.activeElement === document.querySelector("#addtab")), true);
  await c.page.locator("#addtab").press("Enter");
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).waitFor();
});

test("closing a focused split board returns focus to its running terminal", async () => {
  await openShell(c, "alpha");
  const terminalKey = (await paneKeys(c, 0))[0];
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: cwResponse(board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] })) }),
  );
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const boardPane = c.page.locator(".squad-board");
  const row = boardPane.getByRole("button", { name: /alpha.*Ticket 64/ });
  await row.waitFor();
  await row.click();
  await boardPane.locator(".movebtn").click();
  await c.page.locator("#menu:not([hidden])").waitFor();
  await c.page.locator("#menu [role='menuitem']").last().click();
  const boardInfo = await paneInfo(c, "board:main");
  assert.deepEqual(await paneKeys(c, boardInfo.tab), [terminalKey, "board:main"]);
  const terminalBefore = await paneInfo(c, terminalKey);
  assert.equal(terminalBefore.wsOpen, true);

  await row.focus();
  assert.equal(await row.evaluate((el) => el === document.activeElement), true);
  await c.page.keyboard.press("Control+Alt+W");
  await until("board closes while split terminal survives", async () => !(await paneInfo(c, "board:main")).exists);
  const terminalAfter = await paneInfo(c, terminalKey);
  assert.equal(terminalAfter.exists, true);
  assert.equal(terminalAfter.wsOpen, true);
  assert.equal(terminalAfter.focused, true);
  assert.deepEqual(await paneKeys(c, boardInfo.tab), [terminalKey]);
  assert.equal((await tabInfo(c, boardInfo.tab)).focus, terminalKey);
  assert.equal(terminalAfter.termFocused, true);
});

test("restore keeps the first valid saved board and final keyboard close focuses New Tab", async () => {
  await c.page.evaluate(() => {
    localStorage.setItem(
      "cockpit.layout.v1",
      JSON.stringify({
        v: 1,
        active: 1,
        tabs: [
          { focus: "board:main", root: { t: "p", k: "board", id: "main" } },
          {
            focus: "board:main",
            root: {
              t: "s",
              d: "row",
              r: 0.5,
              a: { t: "p", k: "board", id: "main" },
              b: { t: "p", k: "board", id: "main" },
            },
          },
          { focus: "board:wrong", root: { t: "p", k: "board", id: "wrong" } },
        ],
      }),
    );
  });
  await c.page.reload();
  await c.page.locator(".squad-board").waitFor();
  await until("restore prunes duplicate board leaves", async () => {
    const state = await c.page.evaluate(async () => {
      const base = new URL(document.querySelector("script[type='module']")?.getAttribute("src") ?? "/", location.href);
      const { state } = await import(new URL("core/state.js", base).href);
      return {
        boards: [...state.panes.keys()].filter((key) => key === "board:main").length,
        tabs: state.tabList.length,
        active: state.tabList.indexOf(state.activeTab),
      };
    });
    return state.boards === 1 && state.tabs === 1 && state.active === 0;
  });
  await assertAccessible(c.page, "restored-squad-board");
  await c.page.keyboard.press("Control+Alt+W");
  await until("final board pane closes", async () =>
    c.page
      .locator(".squad-board")
      .count()
      .then((n) => n === 0),
  );
  assert.equal(await c.page.evaluate(() => document.activeElement === document.querySelector("#addtab")), true);
  await c.page.locator("#addtab").press("Enter");
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  await until("one board reopens after final close", async () =>
    c.page
      .locator(".squad-board")
      .count()
      .then((n) => n === 1),
  );
});
