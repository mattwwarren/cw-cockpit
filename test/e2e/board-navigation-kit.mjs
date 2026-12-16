import assert from "node:assert/strict";
import { agentsResponse, board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { boardPollState, holdNextResponse } from "./board-kit.mjs";
import { until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";
import { paneInfo } from "./pane-kit.mjs";

const uuid = "11111111-1111-4111-8111-111111111111";
const workerUuid = "22222222-2222-4222-8222-222222222222";

/** @typedef {{ id: string, sessionId: string, kind: string, state: string, cwd: string }} AgentRow */

/** A fresh, selected-ticket fixture whose ownership and daemon surface can be varied per case. */
/**
 * @param {{ sequence?: number, parentSurface?: string | null, workerSurface?: string | null,
 *   parentSessionId?: string, workerSessionId?: string, parentLabel?: string }} [options]
 */
export function navigationCwResponse({
  sequence = 1,
  parentSurface = null,
  workerSurface = null,
  parentSessionId,
  workerSessionId,
  parentLabel = "Orchestrator Alpha",
} = {}) {
  const identity = (label, role, surface) => ({
    label,
    cwSessionId: `cw-${role}`,
    claudeSessionId:
      role === "parent" && parentSessionId
        ? parentSessionId
        : role === "worker" && workerSessionId
          ? workerSessionId
          : surface?.startsWith("22222222")
            ? workerUuid
            : uuid,
    surfaceRef: surface,
  });
  const linkedTicket = ticket({
    ticketId: "67",
    client: "alpha",
    links: {
      stale: false,
      state: "matched",
      current: {
        parent: identity(parentLabel, "parent", parentSurface),
        worker: identity("Worker Alpha", "worker", workerSurface),
      },
      historical: { parent: null, worker: null },
      targets: {
        parent: parentSurface
          ? {
              surfaceRef: parentSurface,
              expectedSessionId: identity("", "parent", parentSurface).claudeSessionId,
              bindingId: "parent-binding",
            }
          : null,
        worker: workerSurface
          ? {
              surfaceRef: workerSurface,
              expectedSessionId: identity("", "worker", workerSurface).claudeSessionId,
              bindingId: "worker-binding",
            }
          : null,
      },
    },
  });
  const at = Date.now();
  const value = board({ sequence, tickets: [linkedTicket], at });
  const paired = { ok: true, attemptAt: at, settledAt: at, error: null };
  value.latestSettlements = { tasks: paired, peek: paired };
  return { ...cwResponse(value), generatedAt: new Date(at).toISOString() };
}

/** @param {...string} ids @returns {AgentRow[]} */
export const navigationAgents = (...ids) => {
  const rows = (ids.length ? ids : ["11111111"]).map((id) => ({
    id,
    sessionId: id.startsWith("22222222") ? workerUuid : uuid,
    kind: "background",
    state: "working",
    cwd: "/workspace/alpha",
  }));
  return /** @type {AgentRow[]} */ (agentsResponse(rows));
};

/** Test-only Claude CLI that answers agents and leaves requested attachments open. */
export const claudeStub = (rows) => `#!/bin/sh
if [ "$1" = "agents" ]; then
  printf '%s\\n' '${JSON.stringify(rows)}'
  exit 0
fi
if [ "$1" = "attach" ]; then
  printf 'stub attached\\n'
  exec sleep 30
fi
exit 2
`;

export async function exerciseOpenInterruption(cause) {
  const agents = navigationAgents("11111111", "22222222");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  let arrived;
  let release;
  const entered = new Promise((resolve) => (arrived = resolve));
  const held = new Promise((resolve) => (release = resolve));
  const snapshot = () => navigationCwResponse({ parentSurface: "11111111" });
  await c.page.route("**/api/cw*", (route) => route.fulfill({ json: snapshot() }));
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  await c.page.route(
    "**/api/cw?wait=1*",
    async (route) => {
      const body = snapshot();
      if (cause === "transit expiry") body.board.maxAgeMs = 300;
      arrived();
      await held;
      await route.fulfill({ json: body });
    },
    { times: 1 },
  );
  try {
    if (cause === "tab switch") {
      await c.page.locator("#cockpit > summary").click();
      await c.page.locator("#list .row[data-attach='22222222']").click();
    }
    await c.page.keyboard.press("Control+Shift+O");
    const row = c.page.getByRole("button", { name: /alpha.*Ticket 67/ });
    const open = c.page.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ });
    const status = c.page.locator(".board-details:not([hidden]) .board-action-status");
    const { cwOrdinal } = await boardPollState(c.page);
    await row.click();
    await open.click();
    await entered;
    if (cause === "tab switch") {
      await c.page.getByRole("tab", { name: "22222222", exact: true }).click();
      await c.page.keyboard.press("Control+Shift+O");
      assert.equal(await status.textContent(), "");
      assert.equal(await row.evaluate((el) => el === document.activeElement), true);
    } else {
      await c.page.waitForFunction((deadline) => Date.now() >= deadline, Date.now() + 350);
    }
    release();
    await until(
      "the waited board response is published",
      async () => (await boardPollState(c.page)).cwOrdinal > cwOrdinal,
    );
    if (cause === "transit expiry") {
      await status.filter({ hasText: "Squad board data is stale" }).waitFor({ timeout: 3000 });
      await assertAccessible(c.page, "board-expired-in-transit");
      await c.shot("board-expired-in-transit");
    }
    assert.equal(await c.page.getByRole("tab", { name: /Squad board/ }).getAttribute("aria-selected"), "true");
    assert.equal((await paneInfo(c, "11111111")).exists, false);
    if (cause === "tab switch") {
      assert.equal(await row.evaluate((el) => el === document.activeElement), true);
      await assertAccessible(c.page, "board-open-cancelled");
      await c.shot("board-open-cancelled");
      await open.press("Enter");
      await until("a new Open press connects", async () => (await paneInfo(c, "11111111")).wsOpen);
    }
  } finally {
    release();
    await c.close();
  }
}

/** @param {boolean} sameOwner */
export async function exerciseSettlingRoster(sameOwner) {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  const paired = navigationCwResponse({ sequence: 2, parentSurface: "11111111" });
  const unpaired = structuredClone(paired);
  unpaired.board.sequence = 1;
  unpaired.board.latestSettlements.peek.attemptAt++;
  if (!sameOwner) paired.board.clients[0].tickets[0].links.current.parent.cwSessionId = "new-cw-parent";
  let waited = 0;
  let release;
  let settled = false;
  const held = new Promise((resolve) => (release = resolve));
  await c.page.route("**/api/cw*", async (route) => {
    if (new URL(route.request().url()).searchParams.has("wait") && ++waited === 2) await held;
    await route.fulfill({ json: settled ? paired : unpaired });
  });
  await c.page.route("**/api/agents*", (route) => route.fulfill({ json: agents }));
  try {
    await c.page.setViewportSize({ width: 700, height: 700 });
    await c.page.keyboard.press("Control+Shift+O");
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).click();
    const open = c.page.getByRole("button", { name: /Open orchestrator: Orchestrator Alpha/ });
    await open.press("Enter");
    await until("Open joins the settling roster", () => waited === 2, 3500);
    await c.page.getByText("Checking the orchestrator session…", { exact: true }).first().waitFor();
    assert.equal(sockets.length, 0);
    const boardTab = c.page.getByRole("tab", { name: /Squad board/ });
    assert.equal(await boardTab.getAttribute("aria-selected"), "true");
    settled = true;
    release();
    if (sameOwner) {
      await until("Open focuses the connected owner", async () => {
        const pane = await paneInfo(c, "11111111");
        return pane.termFocused && pane.wsOpen;
      });
      assert.equal(sockets.length, 1);
    } else {
      await c.page
        .locator(".board-action-status")
        .getByText(/The orchestrator session changed/)
        .waitFor();
      assert.equal(await boardTab.getAttribute("aria-selected"), "true");
      assert.equal(await c.page.locator(".xterm").count(), 0);
      assert.equal(sockets.length, 0);
    }
  } finally {
    release();
    await c.close();
  }
}

export async function exerciseContradictorySurfaces() {
  const c = await launchCockpit();
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  try {
    const response = navigationCwResponse({ parentSurface: "11111111", workerSurface: "22222222" });
    const { current } = response.board.clients[0].tickets[0].links;
    current.parent.surfaceRef = null;
    current.worker.surfaceRef = "33333333";
    await c.page.route("**/api/cw*", (route) => route.fulfill({ json: response }));
    await c.page.route("**/api/agents*", (route) => route.fulfill({ json: navigationAgents("11111111", "22222222") }));
    await c.page.keyboard.press("Control+Shift+O");
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).press("Enter");
    for (const name of [/Open orchestrator: Orchestrator Alpha/, /Open worker: Worker Alpha/])
      assert.ok(await c.page.getByRole("button", { name }).isDisabled());
    assert.ok(await c.page.getByRole("button", { name: "Link orchestrator", exact: true }).isVisible());
    assert.equal(await c.page.getByRole("tab", { name: /Squad board/ }).getAttribute("aria-selected"), "true");
    assert.equal(await c.page.locator(".xterm").count(), 0);
    assert.deepEqual(sockets, []);
    await assertAccessible(c.page, "board-conflicting-surfaces");
    await c.shot("board-conflicting-surfaces");
  } finally {
    await c.close();
  }
}

export async function exerciseRevertedBoardRead() {
  const agents = navigationAgents("11111111");
  const c = await launchCockpit({ stubs: { claude: claudeStub(agents) } });
  const sockets = [];
  c.page.on("websocket", (socket) => sockets.push(socket.url()));
  let sequence = 1;
  let holdAgents = false;
  let agentsPollHeld = false;
  let releaseAgents;
  const heldAgents = new Promise((resolve) => (releaseAgents = resolve));
  await c.page.route("**/api/cw*", (route) => {
    const parentLabel = sequence === 2 ? "Orchestrator Beta" : "Orchestrator Alpha";
    const response = navigationCwResponse({ sequence, parentSurface: "11111111", parentLabel });
    if (sequence === 2) response.board.clients[0].tickets[0].links.targets.parent.bindingId = "other-owner";
    return route.fulfill({ json: response });
  });
  const periodicAgents = (/** @type {URL} */ url) =>
    url.pathname === "/api/agents" && url.searchParams.get("fresh") !== "1";
  await c.page.route(periodicAgents, async (route) => {
    if (holdAgents) {
      agentsPollHeld = true;
      await heldAgents;
    }
    await route.fulfill({ json: agents });
  });
  let gate;
  try {
    await c.page.setViewportSize({ width: 700, height: 700 });
    await c.page.keyboard.press("Control+Shift+O");
    await c.page.getByRole("button", { name: /alpha.*Ticket 67/ }).press("Enter");
    const open = c.page.getByRole("button", { name: "Open orchestrator: Orchestrator Alpha" });
    const boardTab = c.page.getByRole("tab", { name: /Squad board/ });
    const status = c.page.locator(".board-details:not([hidden]) .board-action-status");
    await open.press("Enter");
    await until("the original owner's pane connects", async () => (await paneInfo(c, "11111111")).wsOpen);
    await c.page.keyboard.press("Control+Shift+O");

    holdAgents = true;
    gate = holdNextResponse(c.page, "**/api/agents?fresh=1*");
    const { cwOrdinal } = await boardPollState(c.page);
    await open.press("Enter");
    await gate.arrived();
    await until("a periodic Claude read is held", () => agentsPollHeld, 5000);
    await until(
      "the first board refresh publishes A",
      async () => (await boardPollState(c.page)).cwOrdinal > cwOrdinal,
    );
    sequence = 2;
    await c.page.getByRole("button", { name: "Open orchestrator: Orchestrator Beta" }).waitFor();
    sequence = 3;
    await open.waitFor();
    assert.equal(await boardTab.getAttribute("aria-selected"), "true");
    const { agentsOrdinal } = await boardPollState(c.page);
    gate.release();
    await until(
      "the deliberate Claude read is accepted",
      async () => (await boardPollState(c.page)).agentsOrdinal > agentsOrdinal,
    );
    assert.equal(await status.textContent(), "Checking the orchestrator session…");
    releaseAgents();
    const feedback = status.filter({ hasText: "The orchestrator session changed" });
    await feedback.scrollIntoViewIfNeeded({ timeout: 4000 });
    assert.equal(await boardTab.getAttribute("aria-selected"), "true");
    assert.equal((await paneInfo(c, "11111111")).termFocused, false);
    assert.equal(sockets.length, 1);
    await assertAccessible(c.page, "board-reverted-binding");
    await c.shot("board-reverted-binding");
  } finally {
    releaseAgents();
    gate?.release();
    await gate?.remove();
    await c.page.unroute(periodicAgents);
    await c.close();
  }
}
