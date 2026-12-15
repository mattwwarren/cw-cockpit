import assert from "node:assert/strict";
import { test } from "node:test";
import { buildView } from "../cw-projection.mjs";
import {
  agentsInputIssue,
  boardIssue,
  cwInputIssue,
  settleAgentsPoll,
  settleCwPoll,
} from "../public/lib/board/input.js";
import { agentsResponse, board, cwResponse } from "./board-fixtures.mjs";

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

  const cw = settleCwPoll({ watermark: 0, cw: {}, boardPoll: null }, { requestOrdinal: 1, body: cwResponse() });
  assert.equal(cw.renderRail, true);
  assert.equal(cw.publishBoard, true);
  const badBoard = board();
  badBoard.roster.publishedAt = null;
  const separate = settleCwPoll(cw, { requestOrdinal: 2, body: cwResponse(badBoard) });
  assert.equal(separate.cwPoll.status, "success");
  assert.equal(separate.boardPoll.status, "failure");
  assert.equal(separate.cw.ready, true);
  assert.equal(separate.publishBoard, true);
  const late = settleCwPoll(separate, { requestOrdinal: 1, error: "obsolete" });
  assert.equal(late.renderRail, false);
  assert.equal(late.publishBoard, false);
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
