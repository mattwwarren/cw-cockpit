import assert from "node:assert/strict";
import { test } from "node:test";
import { SESSION_RE } from "../launcher.mjs";
import { createSessionList, LIST_SEPARATOR } from "../tmux-list.mjs";

const row = (...fields) => fields.join(LIST_SEPARATOR);

// A server pane's row; only the three dead-pane fields vary between cases.
const pane = (dead, status, signal) =>
  row("cockpit-api-abcd", "api", "API", "/w/api", "0", "1", "env", "server", dead, status, signal);

// Answers each `list-sessions` with the next queued output; `run-shell` prints nothing.
function fakeTmux(...reads) {
  const calls = [];
  const tmux = async (args) => {
    calls.push(args[0]);
    if (args[0] !== "list-sessions") return { stdout: "", stderr: "" };
    return { stdout: `${reads.shift()}\n`, stderr: "" };
  };
  return { calls, list: createSessionList(tmux, SESSION_RE) };
}

test("a dead pane with no status or signal is nudged and read again", async () => {
  const { calls, list } = fakeTmux(pane("1", "", ""), pane("1", "7", ""));
  const [session] = await list();
  assert.deepEqual(calls, ["list-sessions", "run-shell", "list-sessions"]);
  assert.equal(session.exitCode, 7);
});

// The fake answers whatever is asked, so pin that tmux is asked for the signal where it is read.
test("the read asks tmux for the dead pane's signal as the eleventh field", async () => {
  const formats = [];
  await createSessionList(async (args) => {
    formats.push(args.at(-1).split(LIST_SEPARATOR));
    return { stdout: "", stderr: "" };
  }, SESSION_RE)();
  assert.equal(formats[0]?.[10], "#{pane_dead_signal}");
});

test("a live, exited or signal-killed pane is read once", async () => {
  for (const { dead, status, signal, exitCode } of [
    { dead: "0", status: "", signal: "", exitCode: null },
    { dead: "1", status: "0", signal: "", exitCode: 0 },
    { dead: "1", status: "", signal: "9", exitCode: null },
  ]) {
    const { calls, list } = fakeTmux(pane(dead, status, signal));
    const [session] = await list();
    assert.deepEqual(calls, ["list-sessions"], `dead=${dead} status=${status} signal=${signal}`);
    assert.equal(session.exited, dead === "1");
    assert.equal(session.exitCode, exitCode);
  }
});

test("a pane still unreaped after the nudge is reported as exited without a code, with no loop", async () => {
  const { calls, list } = fakeTmux(pane("1", "", ""), pane("1", "", ""));
  const [session] = await list();
  assert.deepEqual(calls, ["list-sessions", "run-shell", "list-sessions"]);
  assert.equal(session.exited, true);
  assert.equal(session.exitCode, null);
});

test("a failed nudge does not fail the listing", async () => {
  const reads = [pane("1", "", ""), pane("1", "7", "")];
  const list = createSessionList(async (args) => {
    if (args[0] !== "list-sessions") throw new Error("run-shell failed");
    return { stdout: `${reads.shift()}\n`, stderr: "" };
  }, SESSION_RE);
  const [session] = await list();
  assert.equal(session.exitCode, 7);
});
