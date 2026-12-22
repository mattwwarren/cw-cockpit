import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { connect } from "node:net";
import { delimiter } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pickPort } from "../ports.mjs";
import { killProcess, tailOf } from "./e2e/display.mjs";
import { until } from "./e2e/flows.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";
import { rawRequest } from "./http-fixtures.mjs";

const host = "127.0.0.1";
const token = "upgrade-test-token";
const serverPath = fileURLToPath(new URL("../server.mjs", import.meta.url));

async function startCockpit(t) {
  const home = makeTempHome({});
  t.after(() => rmSync(home.dir, { recursive: true, force: true }));
  const port = await pickPort(0);
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(COCKPIT_|NODE_OPTIONS$|TMUX(?:_PANE)?$)/.test(key)),
  );
  const server = spawn(process.execPath, [serverPath], {
    env: {
      ...inherited,
      PORT: String(port),
      COCKPIT_HOST: host,
      COCKPIT_TOKEN: token,
      COCKPIT_CONFIG: home.config,
      COCKPIT_SERVER_CONFIG: home.servers,
      COCKPIT_TMUX_SOCKET: `cockpit-upgrade-${port}`,
      TMUX_TMPDIR: home.tmuxDir,
      COCKPIT_SESSION_RECORDS: home.sessionRecords,
      COCKPIT_CLAUDE_SESSIONS: home.claudeSessions,
      PATH: `${home.stubs}${delimiter}${process.env.PATH ?? ""}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  t.after(() => killProcess(server));
  const tail = tailOf(server);
  const output = () => tail().replaceAll(token, "[redacted]");
  await until("the server to listen", () => {
    if (server.exitCode !== null || server.signalCode !== null)
      throw new Error(`Cockpit exited before listening\n${output()}`);
    return output().includes("cw-cockpit listening:");
  });
  return { server, port, output };
}

/** Sends an unauthenticated upgrade with `target` verbatim; resolves with every byte received before the close. */
function rawUpgrade(port, target) {
  return new Promise((resolve, reject) => {
    let received = "";
    const socket = connect({ host, port }, () => {
      const lines = [
        `GET ${target} HTTP/1.1`,
        `Host: ${host}:${port}`,
        "Connection: Upgrade",
        "Upgrade: websocket",
        "Sec-WebSocket-Version: 13",
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
      ];
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    });
    socket.setTimeout(5000, () => socket.destroy(new Error("server left the socket open")));
    socket.on("data", (chunk) => {
      received += chunk.toString();
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(received));
  });
}

test("an upgrade without a token is refused with 403", async (t) => {
  const { port } = await startCockpit(t);
  assert.match(await rawUpgrade(port, "/pty"), /^HTTP\/1\.1 403 Forbidden\r\n/);
});

test("a malformed upgrade target closes that socket and leaves the server running", async (t) => {
  const { server, port, output } = await startCockpit(t);
  for (const target of ["//", "//[", "http://", "http://a:99999/"]) {
    assert.equal(await rawUpgrade(port, target), "", target);
    // A crashing server also closes the socket without a byte: only a further request proves it survived.
    assert.equal((await rawRequest({ host, port, path: `/?t=${token}` })).status, 200, output());
    assert.equal(server.exitCode, null, output());
    assert.equal(server.signalCode, null);
  }
});
