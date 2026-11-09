import assert from "node:assert/strict";
import { test } from "node:test";
import { createTmux, LIST_SEPARATOR, RequestError } from "../launcher.mjs";

const name = "cockpit-api-abcd";
const launcher = { id: "api", label: "API", command: ["node", "server.js"], env: { PORT: "3000" } };

function row(purpose, exited) {
  return [name, "api", "API", "/w/api", "0", "1", "sleep", purpose, exited ? "1" : "0", exited ? "0" : ""].join(
    LIST_SEPARATOR,
  );
}

function makeTmux(session) {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    return args[5] === "list-sessions" ? { stdout: `${session}\n`, stderr: "" } : { stdout: "", stderr: "" };
  };
  return { calls, tmux: createTmux({ socket: "t-sock", conf: "/c/tmux.conf", run }) };
}

test("server relaunch respawns only an exited server with its configured command", async () => {
  const { calls, tmux } = makeTmux(row("server", true));
  const invalidName = makeTmux(row("server", true));
  await assert.rejects(
    invalidName.tmux.relaunchServer({ name: "not-a-cockpit-session", cwd: "/w/api", launcher }),
    (err) => err instanceof RequestError && err.message === "bad session name",
  );
  assert.equal(invalidName.calls.length, 0, "invalid names are rejected before tmux runs");
  await assert.rejects(
    tmux.relaunchServer({ name, cwd: "/w/api", launcher: { ...launcher, id: "another-server" } }),
    (err) => err instanceof RequestError && err.status === 409 && err.message.includes("command changed"),
  );
  assert.equal(calls.length, 1, "the command mismatch reads session metadata without respawning");

  await tmux.relaunchServer({ name, cwd: "/w/api", launcher });
  assert.deepEqual(calls.at(-1), [
    "tmux",
    "-u",
    "-L",
    "t-sock",
    "-f",
    "/c/tmux.conf",
    "respawn-pane",
    "-k",
    "-c",
    "/w/api",
    "-e",
    "PORT=3000",
    "-t",
    `=${name}:`,
    "--",
    "/usr/bin/env",
    "--",
    "node",
    "server.js",
  ]);
});

test("server relaunch refuses regular sessions and servers that are still running", async () => {
  for (const [session, message] of [
    [row("terminal", true), "not a server session"],
    [row("server", false), "server is still running"],
  ]) {
    const { calls, tmux } = makeTmux(session);
    await assert.rejects(
      tmux.relaunchServer({ name, cwd: "/w/api", launcher }),
      (err) => err instanceof RequestError && err.message === message,
    );
    assert.equal(calls.length, 1, "a rejected relaunch does not execute respawn-pane");
  }
});
