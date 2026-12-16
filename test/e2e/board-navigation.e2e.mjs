// Operator criteria: select a ticket without attaching; reveal separate role actions; retain a
// native keyboard route and keep the selected row in view while the disclosure is open.
// Verified Open waits across both feeds, rejects superseded reads, and can reveal a saved pane.
// Leaving the board cancels Open, and a response that expires in transit cannot open a pane.
// While a roster pair settles, Open waits for the exact displayed owner. Contradictory surfaces stay unavailable.
import assert from "node:assert/strict";
import { test } from "node:test";
import { agentsResponse, board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { holdNextResponse } from "./board-kit.mjs";
import {
  claudeStub,
  exerciseContradictorySurfaces,
  exerciseOpenInterruption,
  exerciseRevertedBoardRead,
  exerciseSettlingRoster,
  navigationAgents,
  navigationCwResponse,
} from "./board-navigation-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo } from "./pane-kit.mjs";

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

test("contradictory current surfaces disable both verified actions on first disclosure", exerciseContradictorySurfaces);

for (const sameOwner of [true, false])
  test(`Open joins a settling roster with ${sameOwner ? "the same owner" : "a changed owner"}`, () =>
    exerciseSettlingRoster(sameOwner));

test("verified orchestrator and worker actions open their separate live targets", async () => {
  const agents = navigationAgents("11111111", "22222222");
  agents[1].state = "needs_input";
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
    assert.equal(await c.page.getByRole("group", { name: "Worker Alpha" }).locator(".dot.blocked").count(), 1);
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
    await details.getByText(/is using this session reference\. Close that pane/).scrollIntoViewIfNeeded();
    assert.equal(await details.getByRole("button", { name: "Link orchestrator", exact: true }).isVisible(), true);
    assert.equal(sockets.length, 1, "a short-key collision cannot create or focus a second pane");
    await assertAccessible(c.page, "board-short-reference-collision");
    await c.shot("board-short-reference-collision");
  } finally {
    await c.close();
  }
});

for (const cause of ["tab switch", "transit expiry"]) {
  test(`verified Open stays on the board after ${cause}`, () => exerciseOpenInterruption(cause));
}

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

for (const unpaired of [false, true])
  test(`a ${unpaired ? "newer unpaired Peek settlement" : "rejected waited board read"} blocks Open`, async () => {
    const agents = navigationAgents("11111111");
    const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
    const sockets = [];
    c.page.on("websocket", (socket) => sockets.push(socket.url()));
    const response = navigationCwResponse({ parentSurface: "11111111" });
    await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
    await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
    await c.page.route(/\/api\/cw\?wait=1/, (route) => {
      if (!unpaired) return route.fulfill({ status: 502, json: { error: "offline" } });
      const json = structuredClone(response);
      const { attemptAt, settledAt } = json.board.sources.peek;
      json.board.latestSettlements.peek = { ok: true, attemptAt: attemptAt + 1, settledAt, error: null };
      return route.fulfill({ json });
    });
    try {
      await c.page.locator("#addtab").click();
      await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
      await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
      const details = c.page.locator(".board-details").filter({ has: c.page.getByText("Sessions", { exact: true }) });
      await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
      await details.getByText(/Squad board data is unavailable/).waitFor({ timeout: 4000 });
      assert.deepEqual(sockets, []);
      assert.equal(
        await details.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).isVisible(),
        true,
      );
      const state = unpaired ? "board-unpaired-peek-feedback" : "board-read-failure-feedback";
      await assertAccessible(c.page, state);
      await c.shot(state);
    } finally {
      await c.close();
    }
  });

test("a newer successful poll cannot rescue a discarded deliberate agents read", async () => {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: navigationCwResponse({ parentSurface: "11111111" }) }),
  );
  await c.page.route("**/api/agents", (route) => route.fulfill({ json: agents }));
  const gate = holdNextResponse(c.page, "**/api/agents?fresh=1*", () => ({ error: "unavailable" }));
  try {
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    await c.page.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ }).click();
    await gate.arrived();
    await c.page.waitForResponse((response) => new URL(response.url()).pathname === "/api/agents");
    assert.deepEqual(sockets, []);
    gate.release();
    await c.page
      .locator(".board-action-status")
      .filter({ hasText: "The Claude session list is unavailable" })
      .waitFor();
    assert.deepEqual(sockets, []);
    await assertAccessible(c.page, "board-discarded-agent-read");
    await c.shot("board-discarded-agent-read");
  } finally {
    gate.release();
    await gate.remove();
    await c.close();
  }
});

async function exerciseOverlappingBoardRead(outcome) {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  const sockets = [];
  const snapshot = () => navigationCwResponse({ parentSurface: "11111111" });
  let holdOrdinary = false;
  let waited = null;
  let releaseOrdinary;
  let ordinaryArrived;
  const ordinary = new Promise((resolve) => (ordinaryArrived = resolve));
  const heldOrdinary = new Promise((resolve) => (releaseOrdinary = resolve));
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/cw*", async (route) => {
    const isWaited = new URL(route.request().url()).searchParams.has("wait");
    const body = snapshot();
    if (isWaited) {
      if (waited !== null && ++waited === 2) {
        body.board.sequence = 2;
        body.board.clients[0].tickets[0].links.targets.parent.bindingId = "new-owner";
      }
    } else if (holdOrdinary) {
      holdOrdinary = false;
      ordinaryArrived();
      await heldOrdinary;
      if (outcome === "failed") return route.fulfill({ status: 502, json: { error: "offline" } });
    }
    await route.fulfill({ json: body });
  });
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  let gate;
  try {
    await c.page.setViewportSize({ width: 700, height: 700 });
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    const open = c.page.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ });
    await open.click();
    await until("the owner's pane is mounted", async () => (await paneInfo(c, "11111111")).wsOpen);
    await c.page.keyboard.press("Control+Shift+O");
    gate = holdNextResponse(c.page, "**/api/agents?fresh=1*");
    waited = 0;
    const firstWait = c.page.waitForResponse((response) => new URL(response.url()).searchParams.has("wait"));
    await open.click();
    await gate.arrived();
    await firstWait;
    if (outcome !== "shared") {
      holdOrdinary = true;
      await ordinary;
    }
    const freshAgents = c.page.waitForResponse((response) => new URL(response.url()).searchParams.has("fresh"));
    gate.release();
    await (await freshAgents).finished();
    await gate.remove();
    const boardTab = c.page.getByRole("tab", { name: /Squad board/ });
    if (outcome !== "shared") {
      assert.equal(await boardTab.getAttribute("aria-selected"), "true", "the newer board read is still held");
    }
    releaseOrdinary();
    await c.page
      .locator(".board-action-status")
      .filter({
        hasText: outcome === "failed" ? "Squad board data is unavailable" : "The orchestrator session changed",
      })
      .scrollIntoViewIfNeeded();
    assert.equal(waited, outcome === "failed" ? 1 : 2, "recheck only when published evidence corroborates the target");
    assert.equal(await boardTab.getAttribute("aria-selected"), "true");
    assert.equal(sockets.length, 1);
    if (outcome === "success") {
      await assertAccessible(c.page, "board-overlapping-refresh");
      await c.shot("board-overlapping-refresh");
      await c.page.emulateMedia({ colorScheme: "dark" });
      await assertAccessible(c.page, "board-overlapping-refresh-dark");
      await c.shot("board-overlapping-refresh-dark");
    }
  } finally {
    releaseOrdinary();
    gate?.release();
    await gate?.remove();
    await c.close();
  }
}

test("a successful overlapping poll still requires a waited board recheck before focus", () =>
  exerciseOverlappingBoardRead("success"));
test("a failed overlapping board poll prevents any automatic recheck or pane focus", () =>
  exerciseOverlappingBoardRead("failed"));
test("Open rechecks the shared feed after Claude settles even without an ordinary board poll", () =>
  exerciseOverlappingBoardRead("shared"));
test("an accepted binding change prevents focus even if the original binding returns", exerciseRevertedBoardRead);

test("verified Open reveals the matching saved pane and guards its first attachment", async () => {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  await c.page.route("**/api/cw*", (route) =>
    route.fulfill({ json: navigationCwResponse({ parentSurface: "11111111" }) }),
  );
  try {
    await c.page.setViewportSize({ width: 700, height: 700 });
    await c.page.locator("#addtab").click();
    await c.page.getByRole("menuitem", { name: "Squad board", exact: true }).click();
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    const open = c.page.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ });
    await row.click();
    await open.click();
    await until("the owner connects", async () => (await paneInfo(c, "11111111")).wsOpen);
    await c.page.keyboard.press("Control+Shift+O");
    await c.page.reload();
    await row.click();
    const restored = await paneInfo(c, "11111111");
    assert.ok(restored.exists && !restored.wsOpen, "the saved pane is in a background tab");
    assert.equal(sockets.length, 1, "restore keeps the background pane unmounted");
    await open.click();
    await until("the restored pane connects and receives focus", async () => {
      const current = await paneInfo(c, "11111111");
      return current.tab === restored.tab && current.wsOpen && current.termFocused;
    });
    assert.equal(sockets.length, 2);
    assert.equal(new URL(sockets[1]).searchParams.get("expectedSessionId"), agents[0].sessionId);
  } finally {
    await c.close();
  }
});
