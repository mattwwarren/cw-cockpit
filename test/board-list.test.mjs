import assert from "node:assert/strict";
import { test } from "node:test";
import { createFeed } from "../cw_feed.mjs";
import {
  boardStatus,
  isAuthoritativeBoard,
  listClients,
  listRows,
  projectBoardList,
  waiting,
} from "../public/lib/board/list.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { board, clock, ticket } from "./board-fixtures.mjs";
import { fakeRun, makeAttemptGates } from "./cw-captures.mjs";

const success = { status: "success", requestOrdinal: 1, error: null };

test("retains rows and remembered client gates through a restarted loading roster", () => {
  const first = board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] });
  first.clients[0].attention = "blocked";
  first.clients[0].laneCap = true;
  first.clients[0].tag = "hold";
  first.clients[0].detail = ["operator note"];
  const accepted = projectBoardList(null, { board: first, outcome: success });
  const restarted = board({ instanceId: "instance-b", sequence: 0, freshness: "empty" });
  restarted.roster = { state: "empty", publishedAt: null, stale: true };
  for (const name of ["tasks", "peek"])
    Object.assign(restarted.sources[name], { ok: false, settledAt: null, dataAt: null, stale: true });
  const next = projectBoardList(accepted, { board: restarted, outcome: { ...success, requestOrdinal: 2 } });
  assert.equal(listRows(next).length, 1);
  assert.equal(listRows(next)[0].ticket.ticketId, "64");
  assert.equal(listRows(next)[0].stale, true);
  assert.deepEqual(listClients(next)[0], {
    name: "alpha",
    attention: "blocked",
    laneCap: true,
    tag: "hold",
    detail: ["operator note"],
    stale: true,
  });
  assert.deepEqual(next.departed, []);
  assert.equal(
    boardStatus(restarted, { status: "success", requestOrdinal: 2 }, listRows(next)),
    "Partial data · Showing last known tickets. Tasks loading · Queue peek loading",
  );
  const failed = projectBoardList(next, {
    board: null,
    outcome: { status: "failure", requestOrdinal: 3, error: "cw unavailable" },
    selectedKey: '["64","alpha"]',
  });
  assert.equal(listRows(failed).length, 1);
  assert.equal(listRows(failed)[0].stale, true);
  assert.equal(listClients(failed)[0].stale, true);
  const recoveredBoard = board({ instanceId: "instance-b", sequence: 1 });
  const recovered = projectBoardList(failed, {
    board: recoveredBoard,
    outcome: { status: "success", requestOrdinal: 4, error: null },
    selectedKey: '["64","alpha"]',
  });
  assert.equal(listRows(recovered).length, 0);
  assert.deepEqual(recovered.departed, [{ key: '["64","alpha"]', ticketId: "64", client: "alpha" }]);
  assert.deepEqual(listClients(recovered), []);
});

test("only a fresh authoritative empty pair confirms ticket departure and fresh status clears gates", () => {
  const initial = board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] });
  initial.clients[0].attention = "blocked";
  const accepted = projectBoardList(null, { board: initial, outcome: success, selectedKey: '["64","alpha"]' });
  const partial = board({ sequence: 2 });
  partial.roster.state = "provisional";
  partial.roster.stale = true;
  const retained = projectBoardList(accepted, { board: partial, outcome: { ...success, requestOrdinal: 2 } });
  assert.equal(listRows(retained).length, 1);
  assert.deepEqual(retained.departed, []);
  const empty = board({ sequence: 3 });
  const cleared = projectBoardList(retained, {
    board: empty,
    outcome: { ...success, requestOrdinal: 3 },
    selectedKey: '["64","alpha"]',
  });
  assert.equal(listRows(cleared).length, 0);
  assert.deepEqual(cleared.departed, [{ key: '["64","alpha"]', ticketId: "64", client: "alpha" }]);
  assert.deepEqual(listClients(cleared), []);
});

test("a board failure preserves the accepted projection without departures", () => {
  const initial = board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] });
  Object.assign(initial.clients[0], { attention: "blocked", laneCap: true, tag: "hold", detail: ["operator hold"] });
  const accepted = projectBoardList(null, { board: initial, outcome: success });
  const failed = projectBoardList(accepted, {
    board: null,
    outcome: { status: "failure", requestOrdinal: 2, error: "disconnected" },
  });
  assert.equal(listRows(failed).length, 1);
  assert.equal(listRows(failed)[0].stale, true);
  assert.deepEqual(listClients(failed)[0], { ...listClients(accepted)[0], stale: true });
  assert.equal(listRows(accepted)[0].stale, false);
  assert.equal(listClients(accepted)[0].stale, false);
  assert.equal(failed.outcome.error, "disconnected");
  assert.deepEqual(failed.departed, []);
});

test("waiting is unavailable when display and rule generations come from different instances", () => {
  assert.equal(
    waiting(
      {
        connection: "connected",
        display: { generation: { instanceId: "B" }, freshness: "fresh", tickets: [{ key: "k" }] },
        ruleGeneration: { instanceId: "A" },
        waitByKey: new Map([["k", { kind: "transit" }]]),
      },
      "k",
    ),
    "Unavailable",
  );
});

test("fresh role clearing stays unavailable even when an older historical role remains", () => {
  const current = ticket({
    ticketId: "64",
    client: "alpha",
    links: {
      stale: false,
      state: "resolved",
      current: { parent: null, worker: { label: "Worker", cwSessionId: "cw-worker" } },
      historical: { parent: { label: "Old orchestrator", cwSessionId: "cw-old" }, worker: null },
      targets: { parent: null, worker: null },
    },
  });
  const accepted = projectBoardList(null, {
    board: board({ tickets: [current] }),
    outcome: success,
  });
  assert.equal(listRows(accepted)[0].roles.parent.value, null);
  assert.deepEqual(listRows(accepted)[0].roles.worker.value, { label: "Worker", cwSessionId: "cw-worker" });
  const stale = ticket({
    ticketId: "64",
    client: "alpha",
    links: { ...current.links, stale: true },
  });
  const retained = projectBoardList(accepted, {
    board: board({ sequence: 2, tickets: [stale], freshness: "retained" }),
    outcome: { ...success, requestOrdinal: 2 },
  });
  assert.equal(listRows(retained)[0].roles.parent.value, null);
  assert.deepEqual(listRows(retained)[0].roles.worker.value, { label: "Worker", cwSessionId: "cw-worker" });
});

test("paired null publication is disconnected and ticket-source failures distinguish empty from retained rows", () => {
  const malformed = board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] });
  malformed.roster.publishedAt = null;
  assert.equal(isAuthoritativeBoard(malformed, success), false);

  const failed = board();
  failed.latestSettlements.tasks = { ok: false, attemptAt: 2, settledAt: 2, error: "bad output" };
  assert.equal(boardStatus(failed, success, []), "Ticket data unavailable · Tasks unavailable: bad output");
  assert.equal(boardStatus(failed, success, [{ ticket: ticket() }]), "Partial data · Tasks unavailable: bad output");
});

test("a reopened step establishes waiting on the first live pair while a peer is pending", async () => {
  const row = ticket({ ticketId: "64", client: "alpha", status: "pending" });
  const producerTime = clock();
  const gates = makeAttemptGates();
  const { tasks, peek } = gates.overrides;
  const { run } = fakeRun({ tasks, peek, status: async () => ({}), sessions: async () => [] });
  const feed = createFeed({ run, now: producerTime.now, intervalMs: 10 });
  const initialTasks = gates.arm("tasks");
  const initialPeek = gates.arm("peek");
  initialTasks.resolve([{ ticket_id: row.ticketId, client: row.client, status: row.status, stage: row.stage }]);
  initialPeek.resolve([]);
  const { board: first } = await feed.get({ wait: true });
  const accepted = projectBoardList(null, { board: first, outcome: success });
  producerTime.set(10);
  const failedTasks = gates.arm("tasks");
  const heldPeek = gates.arm("peek");
  const refresh = feed.refreshDue();
  failedTasks.reject(new Error("newer command error"));
  await refresh.tasks;
  const { board: diagnostic } = await feed.get();
  assert.equal(diagnostic.sequence, first.sequence);
  const time = clock(20);
  const step = createBoardStep({ now: time.now });
  assert.equal(step.sample().ruleGeneration, null);
  assert.equal(waiting(step.sample(), row.key), "Unavailable");

  const next = projectBoardList(accepted, {
    board: diagnostic,
    outcome: { ...success, requestOrdinal: 2 },
    selectedKey: row.key,
  });
  assert.equal(listRows(next).length, 1);
  assert.deepEqual(next.departed, []);
  assert.match(
    boardStatus(diagnostic, success, listRows(next)),
    /^Partial data.*Tasks unavailable: newer command error/,
  );
  const baseline = step.advance({ requestOrdinal: 2, board: diagnostic });
  assert.equal(baseline.kind, "baseline");
  assert.equal(baseline.transition, null);
  assert.equal(waiting(baseline.frame, row.key), "Transit");
  assert.deepEqual(baseline.frame.waitByKey.get(row.key), { kind: "transit", since: 20 });
  time.advance(5);
  const replay = step.advance({ requestOrdinal: 3, board: diagnostic });
  assert.equal(replay.kind, "metadata-only");
  assert.equal(replay.transition, null);
  assert.equal(waiting(replay.frame, row.key), "Transit");
  assert.deepEqual(replay.frame.waitByKey.get(row.key), baseline.frame.waitByKey.get(row.key));
  heldPeek.resolve([]);
  await refresh.peek;
  assert.equal((await feed.get()).board.sequence, first.sequence + 1);
});

test("an unapplied fresh pair reconciles membership despite diagnostics or earlier expiry", () => {
  const row = ticket({ ticketId: "64", client: "alpha" });
  const accepted = projectBoardList(null, { board: board({ tickets: [row] }), outcome: success });
  for (const seenExpired of [false, true]) {
    const fresh = board({ sequence: 2 });
    const expired = board({ sequence: 2, freshness: "expired" });
    const previous = seenExpired
      ? projectBoardList(accepted, { board: expired, outcome: { ...success, requestOrdinal: 2 }, selectedKey: row.key })
      : accepted;
    assert.deepEqual(
      listRows(previous).map(({ key }) => key),
      [row.key],
    );
    assert.deepEqual(previous.departed, []);
    if (seenExpired) {
      assert.match(boardStatus(expired, success, listRows(previous)), /^Partial data · Showing last known tickets\./);
      const populated = board({ sequence: 2, freshness: "expired", tickets: [row] });
      assert.match(boardStatus(populated, success, listRows(previous)), /^Stale data/);
    } else fresh.latestSettlements.tasks = { ok: false, attemptAt: 30, settledAt: 30, error: "held peer" };
    const applied = projectBoardList(previous, {
      board: fresh,
      outcome: { ...success, requestOrdinal: 3 },
      selectedKey: row.key,
    });
    assert.deepEqual(listRows(applied), []);
    assert.deepEqual(applied.departed, [{ key: row.key, ticketId: "64", client: "alpha" }]);
    const replay = projectBoardList(applied, {
      board: fresh,
      outcome: { ...success, requestOrdinal: 4 },
      selectedKey: row.key,
    });
    assert.deepEqual(replay.departed, []);
  }
});

test("healthy empty state is explicit, and unsettled source success does not hide loading", () => {
  assert.equal(boardStatus(board(), success, []), "No active tickets.");
  const pending = board({ freshness: "empty" });
  pending.roster = { state: "empty", publishedAt: null, stale: true };
  pending.latestSettlements.tasks = { ok: true, attemptAt: 1, settledAt: 1, error: null };
  pending.sources.tasks = {
    ok: false,
    attemptAt: 1,
    settledAt: null,
    okAt: null,
    dataAt: null,
    stale: true,
    error: null,
  };
  pending.sources.peek = { ...pending.sources.peek, ok: false, settledAt: null, dataAt: null, stale: true };
  assert.equal(boardStatus(pending, success, []), "Loading · Tasks loading · Queue peek loading");
});
