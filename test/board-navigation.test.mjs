import assert from "node:assert/strict";
import test from "node:test";
import { agentMatch, boardRefreshProblem, splitPlacement, verifiedRoleTarget } from "../public/lib/board/navigation.js";

const uuid = "11111111-1111-4111-8111-111111111111";
const agent = { id: "11111111", sessionId: uuid, kind: "background", state: "working" };

test("verified agent matching requires unique short and full identities and positive liveness", () => {
  assert.deepEqual(agentMatch([agent], "11111111", uuid), { state: "live", agent });
  assert.equal(agentMatch([agent, { ...agent, kind: "interactive" }], "11111111", uuid).state, "ambiguous");
  assert.equal(agentMatch([agent], "11111111", "22222222-2222-4222-8222-222222222222").state, "changed");
  assert.equal(agentMatch([{ ...agent, state: "done" }], "11111111", uuid).state, "ended");
  assert.equal(agentMatch([{ ...agent, state: "unknown" }], "11111111", uuid).state, "unavailable");
  assert.equal(agentMatch([{ ...agent, state: "done", status: "working" }], "11111111", uuid).state, "ended");
});

test("split placement uses caller divider width and exact minimum child width", () => {
  assert.equal(splitPlacement(728, 8, 360), "split");
  assert.equal(splitPlacement(727, 8, 360), "tab");
});

test("role target needs fresh tasks, peek, and sessions from the same accepted board", () => {
  const source = { ok: true, stale: false, dataAt: 90, settledAt: 100 };
  const board = {
    maxAgeMs: 50,
    instanceId: "publisher-a",
    sequence: 1,
    roster: { state: "paired", stale: false, publishedAt: 100 },
    sources: { tasks: source, peek: source, sessions: source },
    clients: [
      {
        tickets: [
          {
            ticketId: "67",
            client: "alpha",
            links: {
              stale: false,
              current: { worker: { label: "Worker", cwSessionId: "cw-1", claudeSessionId: uuid } },
              targets: { worker: { surfaceRef: "11111111", expectedSessionId: uuid, bindingId: "b1" } },
            },
          },
        ],
      },
    ],
  };
  const poll = { latest: { board, receivedAt: 500 }, outcome: { status: "success" } };
  assert.equal(verifiedRoleTarget(poll, JSON.stringify(["67", "alpha"]), "worker", 530).bindingId, "b1");
  assert.equal(verifiedRoleTarget(poll, JSON.stringify(["67", "alpha"]), "worker", 540), null);
  board.sources.sessions = { ...source, stale: true };
  assert.equal(verifiedRoleTarget(poll, JSON.stringify(["67", "alpha"]), "worker", 530), null);
});

test("activation reports stale board sources separately from failed reads", () => {
  const source = { ok: true, stale: false, dataAt: 90, settledAt: 100 };
  const board = {
    maxAgeMs: 50,
    roster: { state: "paired", stale: false, publishedAt: 100 },
    sources: { tasks: source, peek: source, sessions: source },
  };
  const poll = { latest: { board, receivedAt: 500 }, outcome: { status: "success" } };
  assert.equal(boardRefreshProblem(poll, 530), null);
  assert.equal(boardRefreshProblem({ ...poll, outcome: { status: "failure" } }, 530), "unavailable");
  board.sources.sessions = { ...source, stale: true };
  assert.equal(boardRefreshProblem(poll, 530), "stale");
  assert.equal(boardRefreshProblem(poll, 540), "stale");
});
