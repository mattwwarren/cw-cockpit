import { agentsResponse, board, cwResponse, ticket } from "../board-fixtures.mjs";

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
