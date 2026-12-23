import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { connect } from "node:net";
import { delimiter } from "node:path";
import { fileURLToPath } from "node:url";
import { pickPort } from "../ports.mjs";
import { killProcess, tailOf } from "./e2e/display.mjs";
import { until } from "./e2e/flows.mjs";
import { makeTempHome } from "./e2e/temp-home.mjs";

const LOOPBACK = "127.0.0.1";
const SERVER_PATH = fileURLToPath(new URL("../server.mjs", import.meta.url));
/** The token of every server `startCockpit` starts. Random: a test may bind it to 0.0.0.0 with shell access. */
export const COCKPIT_TEST_TOKEN = randomBytes(16).toString("hex");

/** Send the supplied request target without URL normalization. @param {{host:string,port:number,path:string,method?:string,headers?:import('node:http').OutgoingHttpHeaders,body?:string}} options */
export function rawRequest({ body, ...options }) {
  return new Promise((resolve, reject) => {
    const req = request({ ...options, timeout: 5000 }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(new Error("request timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

/**
 * Sends a WebSocket upgrade with `target` verbatim; `headers` adds to or overrides the default ones.
 * `head` resolves to the status line (empty if the server closed first), `closed` to every byte received.
 * @param {number} port @param {string} target @param {Record<string, string>} [headers]
 * @returns {{ socket: import("node:net").Socket, head: Promise<string>, closed: Promise<string> }}
 */
export function rawUpgrade(port, target, headers = {}) {
  let received = "";
  const lines = Object.entries({
    Host: `${LOOPBACK}:${port}`,
    Connection: "Upgrade",
    Upgrade: "websocket",
    "Sec-WebSocket-Version": "13",
    "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
    ...headers,
  }).map(([name, value]) => `${name}: ${value}`);
  const socket = connect({ host: LOOPBACK, port }, () => {
    socket.write(`${[`GET ${target} HTTP/1.1`, ...lines].join("\r\n")}\r\n\r\n`);
  });
  socket.setTimeout(5000, () => socket.destroy(new Error("server left the socket open")));
  const statusLine = () => received.split("\r\n", 1)[0] ?? "";
  const head = new Promise((resolve, reject) => {
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      if (received.includes("\r\n")) resolve(statusLine());
    });
    socket.on("error", reject);
    socket.on("close", () => resolve(statusLine()));
  });
  const closed = new Promise((resolve, reject) => {
    socket.on("error", reject);
    socket.on("close", () => resolve(received));
  });
  // A test may await only one of the two; the other must not fail the run on its own.
  head.catch(() => {});
  closed.catch(() => {});
  return { socket, head, closed };
}

/**
 * Runs `server.mjs` on a temp home until it listens. `env` is added to its environment (COCKPIT_HOST,
 * COCKPIT_ALLOW_LAN_LAUNCH...), `settings` to its launcher config.
 * @param {import("node:test").TestContext} t
 * @param {{ env?: Record<string, string>, settings?: Record<string, unknown> }} [opts]
 */
export async function startCockpit(t, { env = {}, settings = {} } = {}) {
  const home = makeTempHome({});
  t.after(() => rmSync(home.dir, { recursive: true, force: true }));
  writeFileSync(home.config, JSON.stringify({ ...JSON.parse(readFileSync(home.config, "utf8")), ...settings }));
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(COCKPIT_|NODE_OPTIONS$|TMUX(?:_PANE)?$)/.test(key)),
  );
  // The port is picked free and bound by the child a moment later, and the test files that run beside
  // this one pick ports too: a lost race is retried with another port, any other exit fails.
  for (let attempt = 1; ; attempt++) {
    const port = await pickPort(0);
    const server = spawn(process.execPath, [SERVER_PATH], {
      env: {
        ...inherited,
        PORT: String(port),
        COCKPIT_HOST: LOOPBACK,
        COCKPIT_TOKEN: COCKPIT_TEST_TOKEN,
        COCKPIT_CONFIG: home.config,
        COCKPIT_SERVER_CONFIG: home.servers,
        COCKPIT_TMUX_SOCKET: `cockpit-upgrade-${port}`,
        TMUX_TMPDIR: home.tmuxDir,
        COCKPIT_SESSION_RECORDS: home.sessionRecords,
        COCKPIT_CLAUDE_SESSIONS: home.claudeSessions,
        PATH: `${home.stubs}${delimiter}${process.env.PATH ?? ""}`,
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => killProcess(server));
    const tail = tailOf(server);
    const output = () => tail().replaceAll(COCKPIT_TEST_TOKEN, "[redacted]");
    const exited = () => server.exitCode !== null || server.signalCode !== null;
    await until("the server to listen", () => exited() || output().includes("cw-cockpit listening:"));
    if (!exited()) return { server, port, output, home };
    if (attempt === 3 || !output().includes("EADDRINUSE"))
      throw new Error(`Cockpit exited before listening\n${output()}`);
  }
}
