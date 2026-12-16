// Operator criteria: select a ticket without attaching; reveal separate role actions; retain a
// native keyboard route and keep the selected row in view while the disclosure is open.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentsResponse, board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { claudeStub, navigationAgents, navigationCwResponse } from "./board-navigation-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("ticket selection reveals independent session controls without attaching", async () => {
  const c = await launchCockpit({ workspaceDirs: ["alpha"] });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  const snapshot = board({ tickets: [ticket({ ticketId: "67", client: "alpha" })] });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: cwResponse(snapshot) }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agentsResponse([]) }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.waitFor();
    await row.focus();
    await c.page.keyboard.press("Space");
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator/ }).waitFor();
    await details.getByRole("button", { name: /Open worker/ }).waitFor();
    assert.equal(await details.getByRole("button", { name: /Open orchestrator/ }).isDisabled(), true);
    await details.getByRole("button", { name: "Link orchestrator", exact: true }).click();
    assert.match(await details.locator(".board-action-status").textContent(), /Open a work terminal or Claude pane/);
    assert.equal(await row.getAttribute("aria-expanded"), "true");
    await assertAccessible(c.page, "board-ticket-actions");
    await c.shot("board-ticket-actions");
    assert.deepEqual(sockets, []);
  } finally {
    await c.close();
  }
});

test("verified orchestrator and worker actions open their separate live targets", async () => {
  const agents = navigationAgents("11111111", "22222222");
  const c = await launchCockpit({
    stubs: { claude: claudeStub(agents) },
  });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: navigationCwResponse({ parentSurface: "11111111", workerSurface: "22222222" }) }),
  );
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    await c.page
      .locator(".tabview.active .pane")
      .filter({ has: c.page.locator(".xterm") })
      .waitFor();
    await until("verified orchestrator pane opens", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    assert.equal(sockets.length, 1);
    assert.equal(new URL(sockets[0]).searchParams.get("expectedSessionId"), "11111111-1111-4111-8111-111111111111");

    await c.page.keyboard.press("Control+Shift+O");
    await details.getByRole("button", { name: /Open worker: Worker Alpha/ }).click();
    await until("verified worker pane opens", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("22222222")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    assert.equal(sockets.length, 2);
    assert.equal(new URL(sockets[1]).searchParams.get("expectedSessionId"), "22222222-2222-4222-8222-222222222222");
    await assertAccessible(c.page, "board-verified-session-actions");
    await c.shot("board-verified-session-actions");
  } finally {
    await c.close();
  }
});

test("a different full identity under an open short reference blocks a second pane", async () => {
  const first = navigationAgents("11111111");
  let response = navigationCwResponse({ parentSurface: "11111111" });
  let agents = first;
  const c = await launchCockpit({ stubs: { claude: claudeStub(first) } });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    await row.click();
    let details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    await until("first identity opens", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.panes.get("11111111")?.ws?.readyState === WebSocket.OPEN;
      }),
    );
    assert.equal(sockets.length, 1);

    await c.page.keyboard.press("Control+Shift+O");
    response = navigationCwResponse({
      sequence: 2,
      parentSurface: "11111111",
      parentSessionId: "22222222-2222-4222-8222-222222222222",
      parentLabel: "Orchestrator Beta",
    });
    agents = [{ ...first[0], sessionId: "22222222-2222-4222-8222-222222222222" }];
    await until("replacement full identity is authoritative in the board", async () =>
      c.page.evaluate(async () => {
        const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
        const { state } = await import(new URL("core/state.js", base).href);
        return state.boardPoll.latest?.board.clients[0]?.tickets[0]?.links.current.parent.label === "Orchestrator Beta";
      }),
    );
    details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Beta/ }).click();
    await details.getByText(/is using this session reference\. Close that pane/).waitFor();
    assert.equal(sockets.length, 1, "a short-key collision cannot create or focus a second pane");
    await assertAccessible(c.page, "board-short-reference-collision");
    await c.shot("board-short-reference-collision");
  } finally {
    await c.close();
  }
});

test("verified Open stays pending until the waited board read settles and rejects a changed binding", async () => {
  let response = navigationCwResponse({ parentSurface: "11111111" });
  let release;
  let arrived;
  const entered = new Promise((resolve) => (arrived = resolve));
  const held = new Promise((resolve) => (release = resolve));
  const c = await launchCockpit();
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111") }));
  await c.page.route(/\/api\/cw\?wait=1/, async (route) => {
    arrived();
    await held;
    await route.fulfill({ json: response });
  });
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    await entered;
    assert.equal(sockets.length, 0, "there is no pane connection while the required board read is unresolved");
    response = navigationCwResponse({ sequence: 2, parentSurface: "11111111" });
    response.board.clients[0].tickets[0].links.targets.parent.bindingId = "replacement-binding";
    release();
    await details.getByText(/The orchestrator session changed/).waitFor();
    assert.equal(sockets.length, 0, "a settled changed binding fails closed before pane placement");
    await assertAccessible(c.page, "board-changed-binding-feedback");
    await c.shot("board-changed-binding-feedback");
  } finally {
    release();
    await c.close();
  }
});

test("a rejected waited board read reports unavailable data without opening a pane", async () => {
  const c = await launchCockpit();
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: navigationCwResponse({ parentSurface: "11111111" }) }),
  );
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111") }));
  await c.page.route(/\/api\/cw\?wait=1/, (route) => route.fulfill({ status: 502, json: { error: "offline" } }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
    await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    await details.getByText(/Squad board data is unavailable/).waitFor();
    assert.deepEqual(sockets, []);
    await assertAccessible(c.page, "board-read-failure-feedback");
    await c.shot("board-read-failure-feedback");
  } finally {
    await c.close();
  }
});
