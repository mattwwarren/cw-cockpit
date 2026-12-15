import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boardStatus,
  isAuthoritativeBoard,
  listClients,
  listRows,
  projectBoardList,
  waiting,
} from "../public/lib/board/list.js";
import { board, ticket } from "./board-fixtures.mjs";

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
  const accepted = projectBoardList(null, { board: initial, outcome: success });
  const failed = projectBoardList(accepted, {
    board: null,
    outcome: { status: "failure", requestOrdinal: 2, error: "disconnected" },
  });
  assert.equal(listRows(failed).length, 1);
  assert.equal(failed.outcome.error, "disconnected");
  assert.deepEqual(failed.departed, []);
});

test("waiting is unavailable when display and rule generations come from different instances", () => {
  assert.equal(
    waiting(
      {
        connection: "connected",
        display: { generation: { instanceId: "B" }, tickets: [{ key: "k" }] },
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

test("diagnostic-only polls cannot change membership or waiting provenance", () => {
  const first = board({ tickets: [ticket({ ticketId: "64", client: "alpha" })] });
  const accepted = projectBoardList(null, { board: first, outcome: success });
  const diagnostic = board({ sequence: first.sequence });
  diagnostic.latestSettlements.tasks = { ok: false, attemptAt: 20, settledAt: 20, error: "newer command error" };
  const next = projectBoardList(accepted, {
    board: diagnostic,
    outcome: { ...success, requestOrdinal: 2 },
    selectedKey: '["64","alpha"]',
  });
  assert.equal(listRows(next).length, 1);
  assert.equal(listRows(next)[0].stale, true);
  assert.deepEqual(next.departed, []);
  assert.equal(
    waiting(
      {
        connection: "connected",
        display: {
          generation: { instanceId: "instance-a" },
          freshness: "fresh",
          latestSettlements: diagnostic.latestSettlements,
          tickets: [{ key: '["64","alpha"]' }],
        },
        ruleGeneration: { instanceId: "instance-a" },
        waitByKey: new Map([['["64","alpha"]', { kind: "transit" }]]),
      },
      '["64","alpha"]',
    ),
    "Unavailable",
  );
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
