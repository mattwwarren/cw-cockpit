import assert from "node:assert/strict";
import { test } from "node:test";
import { createFeed } from "../cw_feed.mjs";
import { adaptBoard } from "../public/lib/board/snapshot.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";
import { fakeRun } from "./cw-captures.mjs";

test("adapter preserves source display semantics and collision-safe event identity", () => {
  const source = board({
    tickets: [ticket({ ticketId: "a\u0000b", client: "c" }), ticket({ ticketId: "b", client: "a\u0000c" })],
  });
  source.clients[0].attention = "needs_you";
  source.clients[0].laneCap = true;
  source.clients[0].detail = ["busy"];
  const result = adaptBoard(source);
  assert.equal(result.tickets.length, 2);
  assert.equal(result.tickets[0].key, '["a\\u0000b","c"]');
  assert.equal(result.clients[0].attention, "needs_you");
  assert.equal(result.clients[0].laneCap, true);
});

test("A2 JSON tuple keys distinguish the exact client-first delimiter collision", () => {
  const adapted = adaptBoard(
    board({
      tickets: [ticket({ ticketId: "b\u0000c", client: "a" }), ticket({ ticketId: "c", client: "a\u0000b" })],
    }),
  );
  assert.equal(adapted.tickets.length, 2);
  assert.deepEqual(
    adapted.tickets.map((row) => row.key),
    ['["b\\u0000c","a"]', '["c","a\\u0000b"]'],
  );
});

test("unusable sessions disable targets independently of ticket roster freshness", () => {
  const source = board({ at: 0, tickets: [ticket()] });
  source.sources.status.ok = false;
  source.sources.status.stale = true;
  const links = {
    stale: false,
    state: "verified",
    current: { worker: { cwSessionId: "cw", label: "worker", claudeSessionId: null, surfaceRef: null }, parent: null },
    historical: { worker: null, parent: null },
    targets: { worker: { surfaceRef: "s", expectedSessionId: "d", bindingId: "b" }, parent: null },
  };
  source.clients[0].tickets[0].links = links;
  assert.deepEqual(adaptBoard(source).tickets[0].links.targets, links.targets);
  for (const unusable of [{ settledAt: null }, { dataAt: null }, { ok: false, stale: true }]) {
    const sessions = { ...source.sources.sessions, ...unusable };
    const adapted = adaptBoard({ ...source, sources: { ...source.sources, sessions } });
    assert.equal(adapted.freshness, "fresh");
    assert.equal(adapted.tickets.length, 1);
    assert.equal(adapted.tickets[0].links.stale, true);
    assert.equal(adapted.tickets[0].links.state, "verified");
    assert.deepEqual(adapted.tickets[0].links.current, links.current);
    assert.deepEqual(adapted.tickets[0].links.targets, { worker: null, parent: null });
  }
});

test("A1 feed publication adapts the shared cached board", async () => {
  const { run, calls } = fakeRun({
    tasks: () => [{ ticket_id: "63", client: "cockpit", status: "pending", stage: "impl", attempts: 2 }],
    peek: () => [],
    status: () => ({}),
    sessions: () => [],
  });
  const feed = createFeed({ run, now: () => 1000 });
  const response = await feed.get({ wait: true });
  assert.ok(calls.includes("dev-queue tasks --json"));
  const adapted = adaptBoard(response.board);
  assert.equal(response.board.sequence, 1);
  assert.equal(adapted.freshness, "fresh");
  assert.equal(adapted.tickets[0].live, false);
  assert.equal(adapted.tickets[0].ageMin, null);
  assert.equal(adapted.tickets[0].idleMin, 0);
  assert.equal(adapted.tickets[0].wear, 2);
});

test("A1 ticketless gate rows and inherited attention survive adaptation", async () => {
  const { run, calls } = fakeRun({
    tasks: () => [],
    peek: () => [],
    status: () => ({
      gated: { blocked_branch: "main", skip_reason: "lane_cap_blocked", needs_attn: 1, freshness_detail: "behind" },
    }),
    sessions: () => [],
  });
  const feed = createFeed({ run, now: () => 1000 });
  const response = await feed.get({ wait: true });
  assert.ok(calls.includes("dev-queue status --json"));
  const adapted = adaptBoard(response.board);
  assert.deepEqual(adapted.clients[0], {
    name: "gated",
    attention: "blocked",
    laneCap: true,
    tag: "BLOCKED",
    detail: ["blocked branch: main", "skip: lane_cap_blocked", "why: behind", "needs attention: 1"],
    tickets: [],
  });
});

test("step commits baselines once, ignores cached reads and keeps read-only waits", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  const first = step.advance({
    requestOrdinal: 1,
    board: board({ tickets: [ticket({ status: "pending", stage: "impl" })] }),
  });
  assert.equal(first.kind, "baseline");
  const key = first.frame.display.tickets[0].key;
  assert.deepEqual(first.frame.waitByKey.get(key), { kind: "transit", since: 0 });
  assert.equal(Object.isFrozen(first.frame.waitByKey.get(key)), true);
  assert.equal(
    step.advance({ requestOrdinal: 2, board: board({ tickets: [ticket({ status: "pending", stage: "impl" })] }) }).kind,
    "metadata-only",
  );
  assert.equal(
    step.advance({
      requestOrdinal: 3,
      board: board({ sequence: 2, tickets: [ticket({ status: "pending", stage: "impl" })] }),
    }).kind,
    "transition",
  );
  assert.deepEqual(first.frame.waitByKey.get(key), { kind: "transit", since: 0 });
  assert.equal(first.frame.waitByKey.get("absent"), undefined);
  assert.equal(Reflect.set(first.frame.waitByKey.get(key), "kind", "backlog"), false);
  assert.deepEqual(first.frame.waitByKey.get(key), { kind: "transit", since: 0 });
});

test("ordinal zero accepts a first success or transport failure", () => {
  const success = createBoardStep({ now: () => 0 });
  const first = success.advance({ requestOrdinal: 0, board: board() });
  assert.equal(first.kind, "baseline");
  assert.equal(first.frame.connection, "connected");
  assert.equal(success.advance({ requestOrdinal: 0, transportError: "late" }).kind, "ignored");

  const failure = createBoardStep({ now: () => 0 });
  const disconnected = failure.advance({ requestOrdinal: 0, transportError: "offline" });
  assert.equal(disconnected.kind, "disconnected");
  assert.equal(disconnected.frame.connection, "disconnected");
  assert.equal(disconnected.frame.transportError, "offline");
  assert.equal(disconnected.frame.display, null);
  assert.equal(failure.advance({ requestOrdinal: 0, board: board() }).kind, "ignored");
  assert.equal(failure.advance({ requestOrdinal: 1, board: board() }).kind, "baseline");
});

test("clock-only samples reuse immutable display, waits and geometry until the next response", () => {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const first = step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket()] }) }).frame;
  time.set(10);
  const sampled = step.sample();
  assert.equal(sampled.now, 10);
  assert.equal(sampled.display, first.display);
  assert.equal(sampled.waitByKey, first.waitByKey);
  assert.equal(sampled.placements, first.placements);
  assert.equal(sampled.rosterStrip, first.rosterStrip);
  assert.equal(Reflect.set(sampled.placements[0], "x", 0), false);
  assert.equal(Reflect.set(sampled.display.clients[0].tickets[0], "stage", "review"), false);
  assert.equal(step.sample().placements[0].x, 40);

  const updated = step.advance({
    requestOrdinal: 2,
    board: board({ tickets: [ticket({ stage: "review" })] }),
  }).frame;
  assert.equal(updated.placements[0].tier, 4);
  assert.equal(step.sample().placements, updated.placements);
  assert.equal(first.placements[0].tier, 3);
});

test("moment frames use one clock read and preserve history across ignored reads only", () => {
  let reads = 0;
  const step = createBoardStep({ now: () => ++reads });
  const key = '["63","cockpit"]';
  const first = step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ stage: "plan" })] }) });
  assert.equal(reads, 1);
  assert.equal(first.frame.now, 1);
  const changed = step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ stage: "impl" })] }),
  });
  assert.equal(reads, 2);
  assert.equal(changed.frame.now, 2);
  assert.equal(changed.transition.events[0].type, "evolved");
  const originalPose = changed.frame.poses.get(key);
  assert.equal(originalPose.kind, "evolve");
  const ignored = step.advance({ requestOrdinal: 2, board: board({ sequence: 3, tickets: [] }) });
  assert.equal(ignored.kind, "ignored");
  assert.equal(ignored.frame.poses.get(key).kind, "evolve");
  assert.equal(changed.frame.poses.get(key), originalPose);
  step.advance({ requestOrdinal: 3, transportError: "offline" });
  assert.equal(step.sample().poses.get(key), undefined);
  assert.equal(changed.frame.poses.get(key), originalPose);
});

test("mutating a returned rule generation cannot break continuity", () => {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const first = step.advance({ requestOrdinal: 1, board: board() });
  Reflect.set(first.frame.ruleGeneration, "sequence", 99);

  const next = step.advance({ requestOrdinal: 2, board: board({ sequence: 2 }) });
  assert.equal(next.kind, "transition");
  assert.equal(next.transition.previous.generation.sequence, 1);
  assert.equal(next.frame.ruleGeneration.sequence, 2);
});

test("expired same-sequence projection does not reuse a mismatched settled wait", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ status: "pending", stage: "impl" })] }) });
  const expired = board({
    sequence: 1,
    at: 70000,
    freshness: "expired",
    tickets: [ticket({ status: "pending", stage: "impl" })],
  });
  step.advance({ requestOrdinal: 2, board: expired });
  const refreshed = board({ sequence: 1, at: 71000, tickets: [ticket({ status: "running", stage: "review" })] });
  const result = step.advance({ requestOrdinal: 3, board: refreshed });
  assert.equal(result.kind, "metadata-only");
  assert.deepEqual(result.frame.waitByKey.get('["63","cockpit"]'), { kind: null, since: null });
  assert.equal(result.frame.display.tickets[0].status, "running");
  assert.equal(result.frame.ruleGeneration.sequence, 1);
});

test("clock-only samples preserve target candidates and transport loss clears them", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  const b = board({ tickets: [ticket()] });
  b.sources.sessions.stale = false;
  b.clients[0].tickets[0].links = {
    stale: false,
    state: "verified",
    current: { worker: null, parent: null },
    historical: { worker: null, parent: null },
    targets: {
      worker: { surfaceRef: "s", expectedSessionId: "d", bindingId: "b" },
      parent: { surfaceRef: "p", expectedSessionId: "parent", bindingId: "bp" },
    },
  };
  const initial = step.advance({ requestOrdinal: 1, board: b }).frame;
  time.advance(100);
  assert.deepEqual(step.sample().display.tickets[0].links.targets.worker, {
    surfaceRef: "s",
    expectedSessionId: "d",
    bindingId: "b",
  });
  const disconnected = step.advance({ requestOrdinal: 2, transportError: "offline" });
  const retained = disconnected.frame;
  for (const row of [retained.display.tickets[0], retained.display.clients[0].tickets[0]]) {
    assert.equal(row.links.stale, true);
    assert.deepEqual(row.links.targets, { worker: null, parent: null });
  }
  assert.equal(retained.placements, initial.placements);
  assert.equal(retained.waitByKey, initial.waitByKey);
  assert.equal(initial.display.tickets[0].links.targets.parent.bindingId, "bp");
});

test("accepted same-sequence expiry clears both target copies after clock-only retention", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  const fresh = board({ tickets: [ticket()] });
  fresh.clients[0].tickets[0].links = {
    stale: false,
    state: "verified",
    current: { worker: null, parent: null },
    historical: { worker: null, parent: null },
    targets: { worker: { surfaceRef: "surface", expectedSessionId: "daemon", bindingId: "binding" }, parent: null },
  };
  step.advance({ requestOrdinal: 1, board: fresh });
  time.advance(100);
  const sampled = step.sample();
  assert.deepEqual(sampled.display.tickets[0].links.targets.worker, {
    surfaceRef: "surface",
    expectedSessionId: "daemon",
    bindingId: "binding",
  });
  const expired = board({ sequence: 1, at: 70000, freshness: "expired", tickets: [ticket()] });
  const result = step.advance({ requestOrdinal: 2, board: expired });
  assert.equal(result.kind, "metadata-only");
  assert.equal(result.frame.display.freshness, "expired");
  assert.equal(result.frame.display.tickets[0].links.targets.worker, null);
  assert.equal(result.frame.display.clients[0].tickets[0].links.targets.worker, null);
  assert.equal(result.frame.ruleGeneration.sequence, 1);
});

test("freshness arrival after expiry stays metadata-only and forces next baseline", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket({ status: "pending", stage: "impl" })] }) });
  step.advance({ requestOrdinal: 2, board: board({ sequence: 2, at: 70000, freshness: "expired", tickets: [] }) });
  assert.equal(
    step.advance({ requestOrdinal: 3, board: board({ sequence: 2, at: 71000, tickets: [] }) }).kind,
    "metadata-only",
  );
  assert.equal(
    step.advance({ requestOrdinal: 4, board: board({ sequence: 3, at: 72000, tickets: [] }) }).kind,
    "baseline",
  );
});

test("new instances baseline, old instances and non-increasing ordinals are ignored", () => {
  const time = clock(0),
    step = createBoardStep({ now: time.now });
  assert.equal(step.advance({ requestOrdinal: 1, board: board({ sequence: 1 }) }).kind, "baseline");
  assert.equal(
    step.advance({ requestOrdinal: 2, board: board({ sequence: 1, instanceId: "instance-b" }) }).kind,
    "baseline",
  );
  assert.equal(
    step.advance({ requestOrdinal: 3, board: board({ sequence: 2, instanceId: "instance-a" }) }).kind,
    "ignored",
  );
  assert.equal(
    step.advance({ requestOrdinal: 2, board: board({ sequence: 2, instanceId: "instance-b" }) }).kind,
    "ignored",
  );
  assert.equal(
    step.advance({ requestOrdinal: 4, board: board({ sequence: 2, instanceId: "instance-b" }) }).kind,
    "transition",
  );
});

test("a completed departure crowns only current exact-key evidence at prior visible x", () => {
  const time = clock(1),
    step = createBoardStep({ now: time.now });
  step.advance({
    requestOrdinal: 1,
    board: board({ sequence: 1, at: 10, tickets: [ticket({ status: "running", stage: "impl" })] }),
  });
  time.set(2);
  const result = step.advance({
    requestOrdinal: 2,
    board: board({
      sequence: 2,
      at: 20,
      tickets: [],
      terminalEvidence: [{ ticketId: "63", client: "cockpit", status: "completed", disposition: "shipped" }],
    }),
  });
  assert.equal(result.transition.events[0].terminalStatus, "completed");
  assert.equal(result.frame.poses.get('["63","cockpit"]').kind, "ascend");
  assert.deepEqual(result.frame.legends, [
    {
      key: '["63","cockpit"]',
      ticketId: "63",
      client: "cockpit",
      tier: 3,
      at: 2,
      x: 40,
      ageFraction: 0,
    },
  ]);
  time.set(4);
  assert.equal(step.sample().poses.get('["63","cockpit"]'), undefined);
  assert.equal(step.sample().legends[0].ageFraction, 2 / 90);
  time.set(92);
  assert.equal(step.sample().legends[0].ageFraction, 1);
  time.set(92.001);
  assert.deepEqual(step.sample().legends, []);
});
