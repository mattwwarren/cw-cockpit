import assert from "node:assert/strict";
import { test } from "node:test";
import { buildView } from "../cw-projection.mjs";
import { state } from "../public/core/state.js";
import {
  agentsInputIssue,
  boardIssue,
  cwInputIssue,
  settleAgentsPoll,
  settleCwPoll,
} from "../public/lib/board/input.js";
import { boardStatus, createBoardPoll, listRows } from "../public/lib/board/list.js";
import { adaptBoard } from "../public/lib/board/snapshot.js";
import { agentsResponse, board, cwResponse, linkedBoardResponse, ticket } from "./board-fixtures.mjs";

test("agents validation preserves fallback identities and rejects unusable rows", () => {
  assert.equal(
    agentsInputIssue(
      agentsResponse([
        { id: "worker", kind: "background", cwd: "/workspace" },
        { id: null, sessionId: "other", pid: 12, state: "idle" },
        { sessionId: null, pid: 13, name: "fallback" },
      ]),
    ),
    null,
  );
  assert.match(agentsInputIssue([{ id: null, sessionId: "  ", pid: null }]), /fallback identity/);
  assert.match(agentsInputIssue([{ id: "ok", cwd: 42 }]), /cwd/);
});

test("cw rail and board validation distinguish a malformed paired publication", () => {
  const valid = cwResponse();
  assert.equal(cwInputIssue(valid), null);
  assert.equal(boardIssue(valid.board), null);
  const broken = board();
  broken.roster.publishedAt = null;
  assert.match(boardIssue(broken), /roster\.publishedAt/);
  assert.match(cwInputIssue({ ...valid, clients: null }), /clients/);
});

test("shared poll state starts unsettled with empty retained maps", () => {
  const unsettled = { status: "unsettled", requestOrdinal: null, error: null };
  assert.deepEqual(state.agentPoll, unsettled);
  assert.deepEqual(state.cwPoll, unsettled);
  assert.deepEqual(state.boardPoll.outcome, unsettled);
  assert.equal(state.boardPoll.latest, null);
  assert.deepEqual(state.boardPoll.rows, new Map());
  assert.deepEqual(state.boardPoll.clients, new Map());
});

test("poll settlement keeps independent watermarks and retains prior usable data", () => {
  const first = settleAgentsPoll(
    { watermark: 0, agents: [], agentsOk: false, agentsSettled: false },
    { requestOrdinal: 2, body: agentsResponse() },
  );
  assert.equal(first.publishAgents, true);
  assert.equal(first.agents.length, 1);
  const ignored = settleAgentsPoll(first, { requestOrdinal: 1, error: "late failure" });
  assert.equal(ignored.publishAgents, false);
  assert.equal(ignored.agents[0].id, "worker-1");
  const failed = settleAgentsPoll(first, { requestOrdinal: 3, error: "daemon unavailable" });
  assert.equal(failed.agentsOk, false);
  assert.equal(failed.agentsSettled, true);
  assert.equal(failed.agents[0].id, "worker-1");

  const row = { ...ticket({ ticketId: "64", client: "alpha" }), extra: { label: "future field" } };
  const initial = board({ tickets: [row] });
  initial.clients[0].tag = "hold";
  const cw = settleCwPoll({ watermark: 0, cw: {}, boardPoll: null }, { requestOrdinal: 1, body: cwResponse(initial) });
  assert.equal(cw.renderRail, true);
  assert.equal(cw.publishBoard, true);
  assert.deepEqual(cw.boardPoll.outcome, { status: "success", requestOrdinal: 1, error: null });
  const { latest } = cw.boardPoll;
  assert.equal(latest.tickSeconds, initial.tickSeconds);
  assert.equal(latest.board.clients[0].tickets[0].ticketId, "64");
  const display = adaptBoard(latest.board);
  assert.notEqual(display.clients[0].detail, initial.clients[0].detail);
  assert.notEqual(display.sources.tasks, initial.sources.tasks);
  assert.equal("extra" in display.tickets[0], false);
  const badBoard = board();
  badBoard.roster.publishedAt = null;
  const separate = settleCwPoll(cw, { requestOrdinal: 2, body: cwResponse(badBoard) });
  assert.deepEqual(separate.cwPoll, { status: "success", requestOrdinal: 2, error: null });
  assert.deepEqual(separate.boardPoll.outcome, {
    status: "failure",
    requestOrdinal: 2,
    error: "board.roster.publishedAt: invalid timestamp",
  });
  for (const field of ["status", "requestOrdinal", "error"]) assert.equal(field in separate.boardPoll, false);
  assert.equal(separate.boardPoll.latest, latest);
  assert.equal(separate.boardPoll.rows.get('["64","alpha"]').ticket.ticketId, "64");
  assert.equal(separate.boardPoll.clients.get("alpha").tag, "hold");
  assert.equal(separate.cw.ready, true);
  assert.equal(separate.publishBoard, true);
  const late = settleCwPoll(separate, { requestOrdinal: 1, error: "obsolete" });
  assert.equal(late.renderRail, false);
  assert.equal(late.publishBoard, false);
});

test("board adaptation ignores deep JSON extensions in display records", () => {
  const extra = JSON.parse(`${"[".repeat(10_000)}0${"]".repeat(10_000)}`);
  const row = { ...ticket(), extra };
  row.links.historical.parent = { label: "old parent", cwSessionId: "parent", extra };
  const snapshot = board({ tickets: [row] });
  Object.assign(snapshot.roster, { extra });
  Object.assign(snapshot.sources.tasks, { extra });
  snapshot.latestSettlements.tasks = { ok: true, attemptAt: 10, settledAt: 10, error: null, extra };
  const result = settleCwPoll(
    { watermark: 0, cw: {}, boardPoll: null },
    { requestOrdinal: 1, body: cwResponse(snapshot) },
  );
  assert.equal(result.cwPoll.status, "success");
  assert.equal(result.boardPoll.outcome.status, "success");
  const display = adaptBoard(result.boardPoll.latest.board);
  for (const record of [display.roster, display.sources.tasks, display.latestSettlements.tasks, display.tickets[0]])
    assert.equal("extra" in record, false);
  assert.deepEqual(display.tickets[0].links.historical.parent, { label: "old parent", cwSessionId: "parent" });
});

test("an unexpected board projection failure commits rail and preserves the accepted board", () => {
  const initial = board({ tickets: [ticket()] });
  const first = settleCwPoll(
    { watermark: 0, cw: {}, boardPoll: null },
    { requestOrdinal: 1, body: cwResponse(initial) },
  );
  const candidate = board({ sequence: 2, tickets: [ticket()] });
  const detail = candidate.clients[0].detail;
  candidate.clients[0].tag = "maintenance";
  detail[Symbol.iterator] = () => {
    throw new Error("projection failed");
  };
  assert.equal(boardIssue(candidate), null);
  const body = { ...cwResponse(candidate), clientNames: ["updated rail"] };
  const failed = settleCwPoll(first, { requestOrdinal: 2, body }, '["63","cockpit"]');
  assert.deepEqual(failed.cw.clientNames, ["updated rail"]);
  assert.deepEqual(failed.cwPoll, { status: "success", requestOrdinal: 2, error: null });
  assert.deepEqual(failed.boardPoll.outcome, {
    status: "failure",
    requestOrdinal: 2,
    error: "board: unable to project snapshot",
  });
  assert.equal(failed.publishBoard, true);
  for (const key of ["latest", "rows", "clients", "generationTracker"])
    assert.equal(failed.boardPoll[key], first.boardPoll[key]);
  assert.deepEqual(failed.boardPoll.departed, []);

  candidate.clients[0].detail = [];
  const recovered = settleCwPoll(failed, { requestOrdinal: 3, body });
  assert.equal(recovered.boardPoll.outcome.status, "success");
  assert.equal(recovered.boardPoll.latest.board.sequence, 2);
});

test("cw commits rail responses independently of repeated and obsolete board generations", () => {
  const poll = (previous, requestOrdinal, snapshot) =>
    settleCwPoll(previous, {
      requestOrdinal,
      body: { ...cwResponse(snapshot), clientNames: [String(requestOrdinal)] },
    });
  const a = poll({ watermark: 0, cw: {}, boardPoll: null }, 1, board({ sequence: 2 }));
  const repeated = poll(a, 2, board({ sequence: 2 }));
  assert.equal(repeated.publishBoard, true);
  assert.equal(repeated.boardPoll.latest.requestOrdinal, 2);

  const regressed = poll(repeated, 3, board({ sequence: 1 }));
  assert.equal(regressed.publishBoard, false);
  assert.equal(regressed.boardPoll, repeated.boardPoll);
  assert.deepEqual(regressed.cw.clientNames, ["3"]);

  const b = poll(regressed, 4, board({ instanceId: "instance-b" }));
  const disconnected = settleCwPoll(b, { requestOrdinal: 5, error: "offline" });
  const superseded = poll(disconnected, 6, board({ sequence: 3 }));
  assert.equal(superseded.publishBoard, false);
  assert.equal(superseded.boardPoll, disconnected.boardPoll);
  assert.equal(superseded.watermark, 6);
  assert.deepEqual(superseded.cw.clientNames, ["6"]);
});

test("board projection retains status-only gates without borrowing ticket attention", () => {
  const status = [
    { name: "alpha", pending: 0, needsAttn: 0, skipReason: null, blockedBranch: null, freshnessDetail: "waiting" },
  ];
  const tickets = [{ ticketId: "1", client: "alpha", recommend: /** @type {"STOP"} */ ("STOP") }];
  const rail = buildView({ tickets, clients: [] });
  const boardView = buildView({ tickets, clients: status }, { board: true });
  assert.equal(rail[0].attention, "needs_you");
  assert.equal(boardView[0].attention, "fine");
  assert.deepEqual(boardView[0].detail, ["why: waiting"]);
});

test("intentional rail-only settlements preserve board authority and wait for fresh evidence", () => {
  const body = linkedBoardResponse(1);
  const { board: snapshot, ...rail } = body;
  const empty = { watermark: 0, cw: {}, boardPoll: createBoardPoll() };
  const omit = (previous, requestOrdinal) =>
    settleCwPoll(previous, { requestOrdinal, boardRequired: false, body: rail });
  const before = omit(empty, 1);
  assert.equal(before.boardPoll.outcome.status, "unsettled");
  assert.equal(before.publishBoard, false);
  assert.equal(before.notifyBoard, false);
  const first = settleCwPoll(before, { requestOrdinal: 2, body });
  first.boardPoll.latest.requestStartedAt = 17;
  first.boardPoll.latest.generatedAt = 42;
  const gap = omit(first, 4);
  assert.equal(gap.watermark, 4);
  assert.equal(gap.cwPoll.status, "success");
  assert.equal(gap.boardPoll.outcome.status, "unsettled");
  assert.equal(gap.publishBoard, false);
  assert.equal(gap.notifyBoard, true);
  assert.deepEqual(gap.boardPoll.departed, []);
  for (const key of ["rows", "clients", "latest", "generationTracker", "authoritativeGeneration", "gateGeneration"])
    assert.equal(gap.boardPoll[key], first.boardPoll[key]);
  assert.equal(gap.boardPoll.latest.generatedAt, 42);
  assert.equal(gap.boardPoll.latest.requestStartedAt, 17);
  assert.equal(listRows(gap.boardPoll)[0].stale, true);
  assert.match(boardStatus(snapshot, gap.boardPoll.outcome, listRows(gap.boardPoll)), /Loading.*last known/);
  for (const settlement of [
    { requestOrdinal: 3, body },
    { requestOrdinal: 3, error: "late" },
  ]) {
    const late = settleCwPoll(gap, settlement);
    assert.equal(late.boardPoll, gap.boardPoll);
    assert.equal(late.notifyBoard, false);
  }
  const repeated = omit(gap, 5);
  assert.equal(repeated.notifyBoard, false);
  const failedRail = settleCwPoll(repeated, { requestOrdinal: 6, boardRequired: false, error: "offline" });
  assert.equal(failedRail.cwPoll.status, "failure");
  assert.equal(failedRail.boardPoll.outcome.status, "unsettled");
  const recovered = settleCwPoll(failedRail, { requestOrdinal: 7, body, boardRequired: false });
  assert.equal(recovered.publishBoard, true);
  assert.equal(recovered.boardPoll.outcome.status, "success");
  const next = settleCwPoll(omit(recovered, 8), { requestOrdinal: 9, body: linkedBoardResponse(2) });
  assert.equal(next.boardPoll.latest.board.sequence, 2);
  for (const invalid of [rail, { ...rail, board: null }, { ...rail, board: {} }]) {
    assert.equal(settleCwPoll(next, { requestOrdinal: 10, body: invalid }).boardPoll.outcome.status, "failure");
  }
});
