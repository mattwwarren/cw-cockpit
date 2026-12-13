import assert from "node:assert/strict";
import { test } from "node:test";
import { diffSnapshots } from "../public/lib/board/diff.js";
import { conditionOf, evolveTicket } from "../public/lib/board/evolution.js";
import { ticket } from "./board-fixtures.mjs";

test("condition precedence and exact values", () => {
  assert.equal(conditionOf(ticket({ recommend: "STOP", status: "blocked_on_user", idleMin: 99 })), "critical");
  assert.equal(conditionOf(ticket({ recommend: "PEEK", idleMin: 99 })), "agitated");
  assert.equal(conditionOf(ticket({ status: "awaiting_operator_signoff", idleMin: 99 })), "agitated");
  assert.equal(conditionOf(ticket({ idleMin: 15 })), "sleeping");
  assert.equal(conditionOf(ticket({ idleMin: 5 })), "dozing");
  assert.equal(conditionOf(ticket({ idleMin: 4.99 })), "content");
});

test("pending egg tiers, raw ghost tiers and wear", () => {
  assert.equal(evolveTicket(ticket({ status: "pending", stage: "plan", stageHighWater: "plan", attempts: 4 })).tier, 0);
  assert.equal(evolveTicket(ticket({ status: "pending", stage: "plan", stageHighWater: "plan" })).ghostTier, null);
  assert.equal(evolveTicket(ticket({ status: "pending", stage: "plan", stageHighWater: "impl" })).ghostTier, 3);
  assert.equal(evolveTicket(ticket({ attempts: 8 })).wear, 8);
});

test("evolved ticket identity is derived from the ticket ID and client", () => {
  const evolved = evolveTicket({ ...ticket(), ticketId: "new" });
  assert.equal(evolved.key, '["new","cockpit"]');
});

test("diff orders appeared, departed and persisting events with raw stage changes", () => {
  const prev = {
    tickets: [
      ticket({ ticketId: "same", stage: "harden", status: "pending", condition: "content" }),
      ticket({ ticketId: "gone" }),
    ],
    terminalEvidence: [],
  };
  const curr = {
    tickets: [
      ticket({ ticketId: "same", stage: "plan", status: "pending", condition: "content" }),
      ticket({ ticketId: "new" }),
    ],
    terminalEvidence: [],
  };
  assert.deepEqual(
    diffSnapshots(prev, curr).map((e) => e.type),
    ["appeared", "departed", "evolved"],
  );
  assert.deepEqual(diffSnapshots(prev, curr)[2], {
    type: "evolved",
    key: '["same","cockpit"]',
    ticketId: "same",
    client: "cockpit",
    fromStage: "harden",
    toStage: "plan",
  });
});

test("departure evidence uses exact composite identity from current snapshot", () => {
  const prev = {
    tickets: [ticket({ ticketId: "x", client: "a", stage: "impl", stageHighWater: "review" })],
    terminalEvidence: [],
  };
  const curr = {
    tickets: [],
    terminalEvidence: [{ ticketId: "x", client: "b", status: "completed", disposition: "shipped" }],
  };
  assert.deepEqual(diffSnapshots(prev, curr)[0], {
    type: "departed",
    key: '["x","a"]',
    ticketId: "x",
    client: "a",
    tier: 4,
    terminalStatus: null,
    disposition: null,
  });
});

test("condition-change events preserve exact endpoint values", () => {
  const previous = { tickets: [ticket({ condition: "content" })], terminalEvidence: [] };
  const current = { tickets: [ticket({ condition: "critical", recommend: "STOP" })], terminalEvidence: [] };
  assert.deepEqual(diffSnapshots(previous, current), [
    {
      type: "conditionChanged",
      key: '["63","cockpit"]',
      ticketId: "63",
      client: "cockpit",
      fromCondition: "content",
      toCondition: "critical",
    },
  ]);
});

test("direct A2 delimiter-collision identities retain separate terminal outcomes", () => {
  const previous = {
    tickets: [
      ticket({ ticketId: "b\u0000c", client: "a", stage: "review" }),
      ticket({ ticketId: "c", client: "a\u0000b", stage: "review" }),
    ],
    terminalEvidence: [],
  };
  const current = {
    tickets: [],
    terminalEvidence: [
      { ticketId: "b\u0000c", client: "a", status: "completed", disposition: "shipped" },
      { ticketId: "c", client: "a\u0000b", status: "failed", disposition: null },
    ],
  };
  const departures = diffSnapshots(previous, current);
  assert.deepEqual(
    departures.map((event) => [event.key, event.terminalStatus]),
    [
      ['["b\\u0000c","a"]', "completed"],
      ['["c","a\\u0000b"]', "failed"],
    ],
  );
});
