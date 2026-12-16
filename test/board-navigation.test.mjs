import assert from "node:assert/strict";
import test from "node:test";
import { agentMatch, boardRefreshProblem, splitPlacement, verifiedRoleTarget } from "../public/lib/board/navigation.js";
import { lookupAgentIdentity } from "../public/lib/claude-agent.js";

const uuid = "11111111-1111-4111-8111-111111111111";
const agent = { id: "11111111", sessionId: uuid, kind: "background", state: "working" };

test("verified agent matching requires unique short and full identities and positive liveness", () => {
  assert.deepEqual(agentMatch([agent], "11111111", uuid), { state: "live", agent });
  assert.equal(agentMatch([agent, { ...agent, kind: "interactive" }], "11111111", uuid).state, "ambiguous");
  assert.equal(agentMatch([agent], "11111111", "22222222-2222-4222-8222-222222222222").state, "changed");
  assert.equal(agentMatch([{ ...agent, state: "done" }], "11111111", uuid).state, "ended");
  assert.equal(agentMatch([{ ...agent, state: undefined, status: "stopped" }], "11111111", uuid).state, "ended");
  assert.equal(agentMatch([{ ...agent, state: "unknown" }], "11111111", uuid).state, "unavailable");
  assert.equal(agentMatch([{ ...agent, state: "done", status: "working" }], "11111111", uuid).state, "ended");
});

test("rail and restore identity lookup requires one valid daemon row and uses the PTY short ID format", () => {
  const row = { ...agent, id: "abcdef12", state: "unknown" };
  assert.equal(lookupAgentIdentity([row], row.id).sessionId, uuid);
  assert.equal(lookupAgentIdentity([{ ...row, id: row.id.toUpperCase() }], row.id.toUpperCase()).sessionId, undefined);
  assert.equal(lookupAgentIdentity([row, { ...row, sessionId: "invalid" }], row.id).problem, "ambiguous");
  assert.equal(lookupAgentIdentity([{ ...row, sessionId: "invalid" }], row.id).sessionId, undefined);
});

test("split placement uses caller divider width and exact minimum child width", () => {
  assert.equal(splitPlacement(728, 8, 360), "split");
  assert.equal(splitPlacement(727, 8, 360), "tab");
});

test("role target needs fresh tasks, peek, and sessions from the same accepted board", () => {
  const source = { ok: true, stale: false, dataAt: 90, attemptAt: 89, settledAt: 90 };
  const board = {
    maxAgeMs: 50,
    instanceId: "publisher-a",
    sequence: 1,
    roster: { state: "paired", stale: false, publishedAt: 100 },
    latestSettlements: { tasks: source, peek: source },
    sources: { tasks: source, peek: source, sessions: source },
    clients: [
      {
        tickets: [
          {
            ticketId: "67",
            client: "alpha",
            links: {
              stale: false,
              current: {
                worker: { label: "Worker", cwSessionId: "cw-1", claudeSessionId: uuid, surfaceRef: "11111111" },
              },
              targets: { worker: { surfaceRef: "11111111", expectedSessionId: uuid, bindingId: "b1" } },
            },
          },
        ],
      },
    ],
  };
  const poll = { latest: { board, generatedAt: 139, requestStartedAt: 500 }, outcome: { status: "success" } };
  const key = JSON.stringify(["67", "alpha"]);
  assert.equal(boardRefreshProblem(poll, 500), null);
  assert.equal(verifiedRoleTarget(poll, key, "worker", 500).bindingId, "b1");
  assert.equal(boardRefreshProblem(poll, 501), "stale");
  assert.equal(verifiedRoleTarget(poll, key, "worker", 501), null);
  const links = board.clients[0].tickets[0].links;
  const { worker } = links.current;
  delete worker.surfaceRef;
  assert.equal(verifiedRoleTarget(poll, key, "worker", 500), null);
  for (const surfaceRef of [null, "22222222"]) {
    worker.surfaceRef = surfaceRef;
    assert.equal(verifiedRoleTarget(poll, key, "worker", 500), null);
  }
  worker.surfaceRef = "11111111";
  links.targets.worker.surfaceRef = "1111111A";
  assert.equal(verifiedRoleTarget(poll, key, "worker", 500), null);
  links.targets.worker.surfaceRef = "11111111";
  links.current.worker.claudeSessionId = links.targets.worker.expectedSessionId =
    "11111111-1111-0111-8111-111111111111";
  assert.equal(verifiedRoleTarget(poll, key, "worker", 500), null);
  links.current.worker.claudeSessionId = links.targets.worker.expectedSessionId = uuid;
  board.sources.sessions = { ...source, stale: true };
  assert.equal(verifiedRoleTarget(poll, key, "worker", 500), null);
});

test("activation reports stale board sources separately from failed reads", () => {
  const source = { ok: true, stale: false, dataAt: 90, attemptAt: 89, settledAt: 100 };
  const board = {
    maxAgeMs: 50,
    roster: { state: "paired", stale: false, publishedAt: 100 },
    latestSettlements: { tasks: source, peek: source },
    sources: { tasks: source, peek: source, sessions: source },
  };
  const poll = { latest: { board, generatedAt: 100, requestStartedAt: 500 }, outcome: { status: "success" } };
  assert.equal(boardRefreshProblem(poll, 530), null);
  assert.equal(boardRefreshProblem({ ...poll, outcome: { status: "failure" } }, 530), "unavailable");
  board.sources.sessions = { ...source, stale: true };
  assert.equal(boardRefreshProblem(poll, 530), "stale");
  assert.equal(boardRefreshProblem(poll, 540), "stale");
});

test("the request duration counts toward expiry before a snapshot is delivered", () => {
  const source = { ok: true, stale: false, dataAt: 90, attemptAt: 89, settledAt: 100 };
  const board = {
    maxAgeMs: 50,
    roster: { state: "paired", stale: false, publishedAt: 100 },
    latestSettlements: { tasks: source, peek: source },
    sources: { tasks: source, peek: source, sessions: source },
  };
  const poll = {
    latest: { board, generatedAt: 100, requestStartedAt: 500 },
    outcome: { status: "success" },
  };
  assert.equal(boardRefreshProblem(poll, 540), "stale");
});
