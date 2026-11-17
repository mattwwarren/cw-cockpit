import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_TMUX_SOCKET } from "../launcher.mjs";
import { recordsFor } from "../records-config.mjs";

test("the operator's own records and Claude files belong to the operator's tmux socket only", () => {
  const own = recordsFor({ HOME: "/home/someone" }, DEFAULT_TMUX_SOCKET);
  assert.equal(own.records.enabled, true);
  assert.match(own.claudeSessions ?? "", /\.claude\/sessions$/);
  const testSocket = recordsFor({ HOME: "/home/someone" }, "cw-cockpit-e2e-1");
  assert.equal(testSocket.records.enabled, false, "a test socket keeps nothing");
  assert.equal(testSocket.claudeSessions, null, "and reads no Claude files");
});

test("explicit paths turn records on for any socket", () => {
  const explicit = recordsFor(
    { COCKPIT_SESSION_RECORDS: "/tmp/x/records.json", COCKPIT_CLAUDE_SESSIONS: "/tmp/x/claude" },
    "cw-cockpit-e2e-1",
  );
  assert.equal(explicit.records.enabled, true);
  assert.equal(explicit.claudeSessions, "/tmp/x/claude");
});
