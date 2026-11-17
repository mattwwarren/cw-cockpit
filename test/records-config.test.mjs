import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_TMUX_SOCKET } from "../launcher.mjs";
import { recordsFor } from "../records-config.mjs";

test("the operator's own records and Claude files belong to the operator's tmux socket only", () => {
  const own = recordsFor({ HOME: "/h" }, DEFAULT_TMUX_SOCKET);
  assert.equal(own.records.file, "/h/.local/state/cw-cockpit/sessions.json");
  assert.match(own.claudeSessions ?? "", /\.claude\/sessions$/);
  const testSocket = recordsFor({ HOME: "/h" }, "cw-cockpit-e2e-1");
  assert.equal(testSocket.records.file, null, "a test socket keeps nothing");
  assert.equal(testSocket.records.enabled, false);
  assert.equal(testSocket.claudeSessions, null, "and reads no Claude files");
});

test("XDG_STATE_HOME from the given env picks the state directory", () => {
  assert.equal(
    recordsFor({ HOME: "/h", XDG_STATE_HOME: "/x" }, DEFAULT_TMUX_SOCKET).records.file,
    "/x/cw-cockpit/sessions.json",
  );
});

test("explicit paths turn records on for any socket", () => {
  const explicit = recordsFor(
    { COCKPIT_SESSION_RECORDS: "/tmp/x/records.json", COCKPIT_CLAUDE_SESSIONS: "/tmp/x/claude" },
    "cw-cockpit-e2e-1",
  );
  assert.equal(explicit.records.file, "/tmp/x/records.json");
  assert.equal(explicit.claudeSessions, "/tmp/x/claude");
});
