// Operator criteria: link a connected work pane even when it shares the board tab, reuse its
// shortcut across tickets for one client, and clear the window-local link with Unlink and reload.
// A terminal ending clears its shortcut. After resuming in place, a new shortcut reflects socket loss.
import assert from "node:assert/strict";
import { test } from "node:test";
import { board, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { countRequests } from "./board-kit.mjs";
import { claudeStub, navigationAgents, navigationCwResponse } from "./board-navigation-kit.mjs";
import { openShell, sessionOf, until, waitForPrompt } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo } from "./pane-kit.mjs";

test("a linked terminal clears its shortcut on exit and offers recovery on a resumed socket drop", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: navigationCwResponse() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: [] }));
  const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
  const linked = c.page.getByText(/Linked by you:/);
  try {
    await openShell(c, "alpha");
    const target = sessionOf(c);
    const shell = c.page.getByRole("group", { name: /Shell.*alpha/ });
    const original = await shell.elementHandle();
    assert.ok(original);
    await c.page.keyboard.press("Control+Shift+O");
    await row.click();
    const link = c.page.getByRole("button", { name: "Link orchestrator", exact: true });
    await link.click();
    await c.page.getByRole("menuitem", { name: /Shell.*alpha/ }).press("Enter");
    await c.page.keyboard.press("Control+Shift+O");
    await linked.waitFor();
    const dropSocket = () =>
      original.evaluate(async (element) => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        [...state.panes.values()].find((pane) => pane.el === element).ws.close();
      });
    await c.page.getByRole("tab", { name: /Shell.*alpha/ }).click();
    await dropSocket();
    const reattach = shell.getByRole("button", { name: /connection closed.*reattach/ });
    await reattach.waitFor();
    c.tmux(["kill-server"]);
    const resume = shell.getByRole("button", { name: /Start it again here/ });
    await resume.waitFor();
    await c.page.keyboard.press("Control+Shift+O");
    await link.waitFor({ timeout: 3000 });
    assert.equal(await linked.count(), 0);
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    await assertAccessible(c.page, "board-ended-terminal-link-cleared");
    await c.shot("board-ended-terminal-link-cleared");
    await c.page.getByRole("tab", { name: /Shell.*alpha/ }).click();
    await resume.press("Enter");
    await resume.waitFor({ state: "hidden" });
    await until("the original pane reconnects", async () => (await paneInfo(c, `tmux:${target.slice(1, -1)}`)).wsOpen);
    await waitForPrompt(c);
    assert.equal(await original.evaluate((element) => element.isConnected), true);
    assert.equal(sessionOf(c), target);
    await c.page.keyboard.press("Control+Shift+O");
    await link.click();
    const choice = c.page.getByRole("menuitem", { name: /Shell.*alpha/ });
    await choice.waitFor();
    assert.equal(await linked.count(), 0, "the resume did not restore the old shortcut");
    await choice.press("Enter");
    await dropSocket();
    await reattach.waitFor({ timeout: 5000 });
    await assertAccessible(c.page, "board-resumed-terminal-disconnected");
    await c.shot("board-resumed-terminal-disconnected");
    await c.page.keyboard.press("Control+Shift+O");
    await linked.waitFor();
    assert.equal(await c.page.getByRole("button", { name: /Open linked pane/ }).isDisabled(), true);
  } finally {
    await c.close();
  }
});

test("manual orchestrator link only focuses an existing work pane and is window-local", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha", "beta"] });
  let response = navigationCwResponse();
  const sockets = [];
  let launches;
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: [] }));
  try {
    await openShell(c, "alpha");
    await openShell(c, "beta");
    launches = countRequests(c.page, "**/api/launch?*");
    const launchCount = launches.count();
    const sessions = c.tmux(["list-sessions", "-F", "#{session_name}"]);
    const terminalKey = await c.page.evaluate(async () => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      return [...state.panes.values()].find((pane) => pane.kind === "tmux")?.key;
    });
    assert.ok(terminalKey);
    const attachedSockets = sockets.length;
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("tab", { name: /Shell.*alpha/i }).click();
    await c.page.locator(".tabview.active .pane .movebtn").click();
    await c.page.getByRole("menuitem", { name: /^Squad board\b/ }).click();
    const original = await paneInfo(c, terminalKey);
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details:visible").filter({ hasText: "Sessions" });
    const link = details.getByRole("button", { name: "Link orchestrator", exact: true });
    await link.focus();
    await c.page.keyboard.press("Enter");
    const menu = c.page.locator("#menu");
    await menu.getByRole("menuitem", { name: /shell.*alpha/i }).waitFor();
    await assertAccessible(c.page, "board-manual-link-picker");
    await c.shot("board-manual-link-picker");
    await c.page.keyboard.press("Enter");
    await c.page.keyboard.press("Control+Shift+O");
    await details.getByText(/Linked by you:/).scrollIntoViewIfNeeded();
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
    assert.equal(c.tmux(["list-sessions", "-F", "#{session_name}"]), sessions, "the existing sessions are reused");

    await c.page.keyboard.press("Control+Shift+O");
    response = {
      ...response,
      board: board({
        sequence: 2,
        at: Date.parse(response.generatedAt),
        tickets: [ticket({ ticketId: "68", client: "alpha" }), ticket({ ticketId: "68", client: "beta" })],
      }),
    };
    const next = c.page.getByRole("button", { name: /alpha.*Ticket 68/ });
    await next.click();
    await details.getByText(/Linked by you:/).waitFor();
    await c.page.getByRole("button", { name: /beta.*Ticket 68/ }).click();
    assert.equal(await details.getByText(/Linked by you:/).count(), 0, "another client has no shortcut");
    await next.click();
    const change = details.getByRole("button", { name: "Change", exact: true });
    await change.focus();
    await c.page.keyboard.press("Enter");
    await menu.getByRole("menuitem", { name: /shell.*alpha/i }).waitFor();
    await c.page.keyboard.press("Escape");
    assert.equal(await change.evaluate((el) => el === document.activeElement), true);
    await details.getByRole("button", { name: "Unlink", exact: true }).click();
    await details.getByText(/Linked by you:/).waitFor({ state: "detached" });
    await link.scrollIntoViewIfNeeded();
    await assertAccessible(c.page, "board-manual-link-unlinked");
    await c.shot("board-manual-link-unlinked");

    await link.click();
    await menu.getByRole("menuitem", { name: /shell.*alpha/i }).click();
    await c.page.keyboard.press("Control+Shift+O");
    await details.getByText(/Linked by you:/).waitFor();
    response = navigationCwResponse({ sequence: 3 });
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

test("a linked pane closed while the board is closed cannot leave a shortcut or link its replacement", async () => {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: navigationCwResponse() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  const rail = c.page.locator("#list .row[data-attach='11111111']");
  const boardPane = c.page.locator(".squad-board");
  const row = boardPane.getByRole("button", { name: /alpha.*Ticket 67/ });
  const link = boardPane.getByRole("button", { name: "Link orchestrator", exact: true });
  try {
    await c.page.locator("#cockpit > summary").click();
    await rail.click();
    await until("Claude connects", async () => (await paneInfo(c, "11111111")).wsOpen);
    await c.page.keyboard.press("Control+Shift+O");
    await row.click();
    await link.click();
    await c.page.getByRole("menuitem").first().click();
    await c.page.keyboard.press("Control+Shift+O");
    await boardPane.getByText(/Linked by you:/).waitFor();
    await boardPane.getByRole("button", { name: "Close Squad board" }).click();
    await c.page.locator(".tabview.active .pane").getByRole("button", { name: "close pane" }).click();
    await rail.click();
    await until("the replacement connects under the same key", async () => (await paneInfo(c, "11111111")).wsOpen);
    await c.page.keyboard.press("Control+Shift+O");
    if ((await row.getAttribute("aria-expanded")) === "false") await row.click();
    assert.equal(await boardPane.getByText(/Linked by you:/).count(), 0);
    assert.equal(await link.isVisible(), true);
  } finally {
    await c.close();
  }
});
