// Operator criteria: link an already mounted work pane to one selected ticket, return to that same
// pane from its shortcut, and clear the window-local link with Unlink and reload.
import assert from "node:assert/strict";
import { test } from "node:test";
import { assertAccessible } from "./axe.mjs";
import { countRequests } from "./board-kit.mjs";
import { navigationCwResponse } from "./board-navigation-kit.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo } from "./pane-kit.mjs";

test("manual orchestrator link only focuses an existing work pane and is window-local", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  let response = navigationCwResponse();
  const sockets = [];
  let launches;
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: [] }));
  try {
    await openShell(c, "alpha");
    launches = countRequests(c.page, "**/api/launch");
    const launchCount = launches.count();
    const terminalKey = await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return [...state.panes.values()].find((pane) => pane.kind === "tmux")?.key;
    });
    assert.ok(terminalKey);
    const original = await paneInfo(c, terminalKey);
    const attachedSockets = sockets.length;
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details").filter({ hasText: "Sessions" });
    const link = details.getByRole("button", { name: "Link orchestrator", exact: true });
    await link.focus();
    await c.page.keyboard.press("Enter");
    const menu = c.page.locator("#menu");
    await menu.getByRole("menuitem", { name: /shell.*alpha/i }).waitFor();
    await assertAccessible(c.page, "board-manual-link-picker");
    await c.shot("board-manual-link-picker");
    await c.page.keyboard.press("Enter");
    await c.page.getByRole("tab", { name: /Squad board/ }).click();
    await details.getByText(/Linked by you:/).waitFor();
    await assertAccessible(c.page, "board-manual-link-linked");
    await c.shot("board-manual-link-linked");
    assert.equal(sockets.length, attachedSockets, "choosing an existing pane adds no PTY connection");
    assert.equal(launches.count(), launchCount, "choosing an existing pane adds no launch request");

    await details.getByRole("button", { name: /Open linked pane/ }).click();
    await until("manual shortcut returns to the original terminal tab", async () => {
      const current = await paneInfo(c, terminalKey);
      return current.tab === original.tab && current.focused;
    });
    assert.equal(sockets.length, attachedSockets, "using the shortcut adds no PTY connection");
    assert.equal(launches.count(), launchCount, "using the shortcut adds no launch request");

    await c.page.getByRole("tab", { name: /Squad board/ }).click();
    const change = details.getByRole("button", { name: "Change", exact: true });
    await change.focus();
    await c.page.keyboard.press("Enter");
    await menu.getByRole("menuitem", { name: /shell.*alpha/i }).waitFor();
    await c.page.keyboard.press("Escape");
    assert.equal(await change.evaluate((el) => el === document.activeElement), true);
    await details.getByRole("button", { name: "Unlink", exact: true }).click();
    await details.getByText(/Linked by you:/).waitFor({ state: "detached" });
    await assertAccessible(c.page, "board-manual-link-unlinked");
    await c.shot("board-manual-link-unlinked");

    response = navigationCwResponse({ sequence: 2 });
    await c.page.reload();
    await c.page.getByRole("tab", { name: /Squad board/ }).waitFor();
    const restoredRow = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await restoredRow.click();
    await c.page.locator(".board-details").getByRole("button", { name: "Link orchestrator", exact: true }).waitFor();
    assert.equal(await c.page.getByText(/Linked by you:/).count(), 0, "reload clears manual links");
  } finally {
    launches?.remove();
    await c.close();
  }
});

test("a manual link follows a moved pane and clears when that pane is replaced", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: navigationCwResponse() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: [] }));
  try {
    await openShell(c, "alpha");
    const key = await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return [...state.panes.values()].find((pane) => pane.kind === "tmux")?.key;
    });
    assert.ok(key);
    await openShell(c, "beta");
    const betaKey = await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return [...state.panes.values()].find((pane) => pane.kind === "tmux" && pane.dir?.endsWith("/beta"))?.key;
    });
    assert.ok(betaKey);
    await c.page.getByRole("tab", { name: /alpha/ }).click();
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details").filter({ hasText: "Sessions" });
    await details.getByRole("button", { name: "Link orchestrator", exact: true }).click();
    await c.page
      .locator("#menu")
      .getByRole("menuitem", { name: /shell.*alpha/i })
      .click();

    await c.page.getByRole("tab", { name: /alpha/ }).click();
    await c.page.locator(".tabview.active .pane .movebtn").click();
    await c.page.locator("#menu [role='menuitem']").nth(1).click();
    await until("the linked pane moves into the board tab", async () => {
      return c.page.evaluate(
        async ({ key, betaKey }) => {
          const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
          const { state } = await import(new URL("core/state.js", base).href);
          return state.panes.get(key)?.tab === state.panes.get(betaKey)?.tab;
        },
        { key, betaKey },
      );
    });
    await c.page.keyboard.press("Control+Shift+O");
    await details.getByRole("button", { name: /Open linked pane/ }).click();
    await until("the same moved pane receives focus", async () => {
      const current = await paneInfo(c, key);
      return current.tab >= 0 && current.focused;
    });

    await c.page
      .getByRole("group", { name: /Shell.*alpha/ })
      .getByRole("button", { name: "close pane" })
      .click();
    await until(
      "pane disposal clears the manual link",
      async () => (await details.locator(".board-manual-label").count()) === 0,
    );
  } finally {
    await c.close();
  }
});
