import assert from "node:assert/strict";
import { agentsResponse, board, cwResponse, ticket } from "../board-fixtures.mjs";
import { assertAccessible } from "./axe.mjs";
import { boardPollState } from "./board-kit.mjs";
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
