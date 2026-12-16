// Board-local route and lifetime probes. Keep these out of the shared pane helpers.

import assert from "node:assert/strict";
import { until } from "./flows.mjs";
import { openPreviewPage, untilFrameShows, writeWorkspaceFile } from "./preview-kit.mjs";

/** @param {import("playwright-core").Page} page @param {string} url */
export function countRequests(page, url) {
  let count = 0;
  const ready = [];
  const handler = async (route) => {
    count += 1;
    for (const resolve of ready.splice(0)) resolve();
    await route.continue();
  };
  page.route(url, handler);
  return {
    count: () => count,
    waitFor: (n) => (count >= n ? Promise.resolve() : new Promise((resolve) => ready.push(resolve))),
    remove: () => page.unroute(url, handler),
  };
}

/**
 * Intercept one response and hold it until release(). The callback receives the live response
 * after it arrives, so the test can change one producer field without inventing an envelope.
 * @param {import("playwright-core").Page} page
 * @param {string} url
 * @param {(body: any) => any} change
 */
export function holdNextResponse(page, url, change = (body) => body) {
  let release;
  let arrived;
  let entered = false;
  const arrival = new Promise((resolve) => (arrived = resolve));
  const released = new Promise((resolve) => (release = resolve));
  const handler = async (route) => {
    entered = true;
    const response = await route.fetch();
    arrived();
    await released;
    const body = await response.json();
    await route.fulfill({ response, json: change(body) });
  };
  page.route(url, handler);
  return {
    arrived: () => arrival,
    release: () => release(),
    entered: () => entered,
    remove: () => page.unroute(url, handler),
  };
}

/**
 * Counts board-owned window event subscriptions over reload, movement and disposal.
 * Install before reload; listeners are keyed by handler and removals decrement the live count.
 * @param {import("playwright-core").Page} page
 */
export async function installBoardListenerProbe(page) {
  await page.addInitScript(() => {
    const counts = { active: 0, added: 0, removed: 0 };
    Object.defineProperty(window, "__boardListenerProbe", { value: counts, configurable: true });
    const listeners = new WeakMap();
    const add = EventTarget.prototype.addEventListener;
    const remove = EventTarget.prototype.removeEventListener;
    EventTarget.prototype.addEventListener = function (type, listener, options) {
      if (this === window && (type === "cockpit:cw-board-polled" || type === "cockpit:agents-polled") && listener) {
        let types = listeners.get(listener);
        if (!types) {
          types = new Set();
          listeners.set(listener, types);
        }
        if (!types.has(type)) {
          types.add(type);
          counts.active += 1;
          counts.added += 1;
        }
      }
      return add.call(this, type, listener, options);
    };
    EventTarget.prototype.removeEventListener = function (type, listener, options) {
      if (this === window && (type === "cockpit:cw-board-polled" || type === "cockpit:agents-polled") && listener) {
        const types = listeners.get(listener);
        if (types?.delete(type)) {
          counts.active -= 1;
          counts.removed += 1;
        }
      }
      return remove.call(this, type, listener, options);
    };
  });
}

/** @param {import("playwright-core").Page} page */
export const boardListenerCounts = (page) =>
  page.evaluate(() => ({
    .../** @type {{ active: number, added: number, removed: number }} */ (Reflect.get(window, "__boardListenerProbe")),
  }));

/** @param {import("playwright-core").Locator} pane @param {RegExp} label */
export async function assertVisibleBoardBanner(pane, label) {
  const banner = pane.locator(".board-banner").filter({ hasText: label });
  await banner.waitFor();
  assert.equal(
    await banner.evaluate((el) => {
      const viewport = el.closest(".board-body").getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return bounds.top >= viewport.top && bounds.bottom <= viewport.bottom;
    }),
    true,
    "the status banner fits inside the board viewport",
  );
}

/** @param {import("playwright-core").Page} page */
export function boardPollState(page) {
  return page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
    const { state } = await import(new URL("core/state.js", base).href);
    return {
      cwOrdinal: state.boardPoll.outcome.requestOrdinal ?? 0,
      agentsOrdinal: state.agentPoll.requestOrdinal ?? 0,
      instanceId: state.boardPoll.latest?.board.instanceId ?? null,
    };
  });
}

/** Wait for the board pane to disappear, then return its live subscription counts. @param {import("playwright-core").Page} page */
export async function waitForBoardClosed(page) {
  await until("board pane disposal", async () => (await page.locator(".squad-board").count()) === 0);
  return boardListenerCounts(page);
}

/** @param {any} c */
export async function closeBoardDuringHeldPoll(c) {
  const late = holdNextResponse(c.page, "**/api/cw*", (body) => {
    const at = Date.now();
    body.board.instanceId = "late-close";
    body.board.sequence = 1;
    body.board.roster = { state: "paired", publishedAt: at, stale: false };
    body.board.clients = [];
    body.board.terminalEvidence = [];
    for (const source of Object.values(body.board.sources))
      Object.assign(source, {
        ok: true,
        stale: false,
        error: null,
        attemptAt: at,
        settledAt: at,
        okAt: at,
        dataAt: at,
      });
    return body;
  });
  await late.arrived();
  await c.page.evaluate(() => {
    const pane = document.querySelector(".squad-board");
    Reflect.set(window, "__closedBoardText", pane.textContent);
    Reflect.set(window, "__closedBoardNode", pane);
  });
  await c.page.locator(".squad-board").getByRole("button", { name: "Close Squad board" }).click();
  assert.equal((await waitForBoardClosed(c.page)).active, 0);
  late.release();
  await until(
    "held board response settles after close",
    async () => (await boardPollState(c.page)).instanceId === "late-close",
  );
  assert.equal(
    await c.page.evaluate(() => {
      const node = Reflect.get(window, "__closedBoardNode");
      return !node.isConnected && node.textContent === Reflect.get(window, "__closedBoardText");
    }),
    true,
  );
  late.remove();
}

/** @param {any} c */
export async function exercisePreviewSuccessorFocus(c) {
  const firstPath = writeWorkspaceFile(c, "alpha/first-successor.md", "# First successor\n");
  const lastPath = writeWorkspaceFile(c, "alpha/last-successor.md", "# Last successor\n");
  await openPreviewPage(c, firstPath);
  await untilFrameShows(c, "First successor", "first-successor.md");
  const showBoard = async () => {
    await c.page.keyboard.press("Control+Shift+O");
    await c.page.locator(".squad-board").waitFor();
  };
  const closeBoard = async () => {
    await c.page.keyboard.press("Control+Alt+W");
    await until("board close shortcut removes pane", async () => (await c.page.locator(".squad-board").count()) === 0);
  };
  const assertPreviewFocused = async (path, expectedTab) => {
    const frame = c.page.locator(`.preview-frame[title="Preview of ${path}"]`);
    assert.equal(await frame.evaluate((el) => el === document.activeElement), true);
    const ownership = await c.page.evaluate(async (src) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const pane = [...state.panes.values()].find((item) => item.kind === "preview" && item.sid === src);
      return {
        active: state.tabList.indexOf(state.activeTab),
        focus: state.activeTab?.focus?.key,
        focused: pane?.el.classList.contains("focused"),
      };
    }, path);
    assert.equal(ownership.active, expectedTab);
    assert.equal(ownership.focus, `preview:${path}`);
    assert.equal(ownership.focused, true);
  };

  await showBoard();
  const boardPane = c.page.locator(".squad-board");
  await boardPane.locator(".movebtn").click();
  await c.page.locator("#menu:not([hidden])").waitFor();
  await c.page.locator("#menu [role='menuitem']").last().click();
  await until("board moves beside the preview", async () =>
    c.page.evaluate(async (path) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const { leavesOf } = await import(new URL("lib/layout.js", base).href);
      const tab = state.panes.get("board:main")?.tab;
      return (
        tab &&
        leavesOf(tab.root).length === 2 &&
        [...state.panes.values()].some((pane) => pane.kind === "preview" && pane.sid === path && pane.tab === tab)
      );
    }, firstPath),
  );
  await closeBoard();
  await assertPreviewFocused(firstPath, 0);

  await showBoard();
  await closeBoard();
  await assertPreviewFocused(firstPath, 0);

  await showBoard();
  await openPreviewPage(c, lastPath);
  await untilFrameShows(c, "Last successor", "last-successor.md");
  await showBoard();
  await closeBoard();
  await assertPreviewFocused(lastPath, 1);
}

/** @param {any} c @param {any} response @param {(page: any, label: string) => Promise<void>} scan */
export async function exercisePhoneBoardMenu(c, response, scan) {
  const url = await c.startLanCompanion();
  const phonePageReady = c.app.waitForEvent("window");
  await c.app.evaluate(async ({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 390,
      height: 844,
      webPreferences: { contextIsolation: true, partition: "board-phone" },
    });
    await window.loadURL("about:blank");
  });
  const phonePage = await phonePageReady;
  await phonePage.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await phonePage.setViewportSize({ width: 390, height: 844 });
  const cdp = await phonePage.context().newCDPSession(phonePage);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await phonePage.goto(url);
  await until("the phone layout restores with LAN launchers", () =>
    phonePage.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return state.restored && state.launchInfo.shellAccess === false && state.launchInfo.launchers.length > 0;
    }),
  );
  const addTab = phonePage.locator("#addtab");
  // Check actionability before arming the menu refresh gate. The real input below is a touch.
  await addTab.click({ trial: true });
  const gate = holdNextResponse(phonePage, "**/api/launchers*", (body) => {
    body.launchers[0].label = "Phone launcher";
    return body;
  });
  const tap = async (locator) => {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    assert.ok(box);
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ ...point, id: 1 }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await phonePage.waitForTimeout(350);
  };
  await tap(addTab);
  const boardItem = phonePage.getByRole("menuitem", { name: "Squad board", exact: true });
  const noteItem = phonePage.getByRole("menuitem", { name: "New scratch note", exact: true });
  const lanNotice = phonePage.getByText("Terminals are disabled while the server is bound to a LAN address.");
  const assertLanMenu = async () => {
    const item = await boardItem.elementHandle();
    assert.equal(await noteItem.count(), 0, "LAN shell access stays disabled on each draw");
    assert.ok(await lanNotice.isVisible());
    return item;
  };
  const firstDraw = await assertLanMenu().finally(gate.release);
  await until("LAN launcher response redraws the open menu", async () =>
    phonePage.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector("script[type='module']")).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return (
        state.launchInfo.shellAccess === false &&
        state.launchInfo.launchers.some((item) => item.label === "Phone launcher")
      );
    }),
  );
  await until("the launcher refresh replaced the original menu item", () =>
    firstDraw.evaluate((el) => !el.isConnected),
  );
  await assertLanMenu();
  await scan(phonePage, "phone-board-menu-shell-disabled");
  await c.shot("phone-board-menu-shell-disabled", phonePage);
  await phonePage.emulateMedia({ colorScheme: "dark" });
  await scan(phonePage, "phone-board-menu-shell-disabled-dark");
  await c.shot("phone-board-menu-shell-disabled-dark", phonePage);
  await tap(boardItem);
  const pane = phonePage.locator(".squad-board");
  await pane.waitFor();
  const alpha = pane.getByRole("button", { name: /alpha.*Ticket 64/ });
  const beta = pane.getByRole("button", { name: /beta.*Ticket 65/ });
  await alpha.waitFor();
  await tap(alpha);
  await until("touch selects alpha", async () => (await alpha.getAttribute("aria-expanded")) === "true");
  await tap(alpha);
  await until("touch collapses alpha", async () => (await alpha.getAttribute("aria-expanded")) === "false");
  await tap(alpha);
  await until("touch reopens alpha", async () => (await alpha.getAttribute("aria-expanded")) === "true");
  await tap(beta);
  await until(
    "touch switches selection to beta",
    async () =>
      (await alpha.getAttribute("aria-expanded")) === "false" && (await beta.getAttribute("aria-expanded")) === "true",
  );
  assert.equal(await alpha.getAttribute("aria-expanded"), "false");
  assert.equal(await beta.getAttribute("aria-expanded"), "true");
  await scan(phonePage, "phone-board-single-selection-dark");
  await c.shot("phone-board-single-selection-dark", phonePage);
  await phonePage.emulateMedia({ colorScheme: "light" });
  await scan(phonePage, "phone-board-single-selection-light");
  await c.shot("phone-board-single-selection-light", phonePage);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: false });
  await cdp.detach();
  gate.remove();
}

/** @param {any} c @param {any} initial @param {any} updated @param {any} afterFocusLoss @param {(page: any, label: string) => Promise<void>} scan */
export async function exerciseBoardScrollPreservation(c, initial, updated, afterFocusLoss, scan) {
  let response = initial;
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.locator("#addtab").click();
  await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
  const pane = c.page.locator(".squad-board");
  await c.page.setViewportSize({ width: 1200, height: 750 });
  const row = (id) => pane.getByRole("button", { name: new RegExp(`Ticket ${id} impl`) });
  const first = row("19");
  assert.ok(
    await first.evaluate((el) => {
      const item = el.closest(".board-item");
      item.scrollIntoView({ block: "start" });
      const body = item.closest(".board-body");
      const top = body.getBoundingClientRect().top;
      return (
        body.scrollTop > 0 &&
        item.previousElementSibling.getBoundingClientRect().bottom <= top &&
        item.getBoundingClientRect().bottom > top
      );
    }),
    "the departing ticket is the first visible row",
  );
  const target = row("20");
  const before = await target.boundingBox();
  assert.ok(before);
  response = updated;
  await until(
    "first visible ticket departs and new tickets appear above the anchor",
    async () => (await first.count()) === 0 && (await row("00").count()) === 1,
  );
  const after = await target.boundingBox();
  assert.ok(after);
  assert.ok(Math.abs(before.y - after.y) <= 2, `row moved from y=${before.y} to y=${after.y}`);
  await scan(c.page, "board-scroll-preserved");
  await c.shot("board-scroll-preserved");

  await target.focus();
  await c.page.keyboard.press("Tab");
  assert.equal(await row("21").evaluate((el) => el === document.activeElement), true);
  response = afterFocusLoss;
  const successor = row("22");
  await until("focus moves to the surviving successor", () =>
    successor.evaluate((el) => el === document.activeElement),
  );
  assert.ok(
    await successor.evaluate((el) => {
      const viewport = el.closest(".board-body").getBoundingClientRect();
      const bounds = el.getBoundingClientRect();
      return bounds.top >= viewport.top && Math.abs(bounds.bottom - viewport.bottom) <= 2;
    }),
    "the viewport scrolls only far enough to show the focused successor",
  );
  await scan(c.page, "board-scroll-successor-focus");
  await c.shot("board-scroll-successor-focus");
}
