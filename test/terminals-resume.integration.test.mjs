// End-to-end over the real server and a real tmux on a private socket: a terminal is recorded as it
// launches, survives its tmux server's death as an ended terminal, is resumed under its own name by
// /api/terminals/resume, and is forgotten when killed. Also the route's guards, and what
// /api/terminals/activity reads from a real pane. Skipped without tmux.
// Never touches the operator's tmux, config, records or Claude session files (all temp paths).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const SERVER = join(dirname(fileURLToPath(import.meta.url)), "..", "server.mjs");
let hasTmux = true;
try {
  execFileSync("tmux", ["-V"], { stdio: "ignore" });
} catch {
  hasTmux = false;
}
const skip = hasTmux ? false : "tmux not installed";
const SOCKET = `cw-cockpit-resume-${randomBytes(3).toString("hex")}`;
const TOKEN = randomBytes(8).toString("hex");
/** @type {string} */
let tmp;
/** @type {string} */
let records;
/** @type {number} */
let port;
/** @type {import("node:child_process").ChildProcess[]} */
const children = [];

const freePort = () =>
  /** @type {Promise<number>} */ (
    new Promise((resolve) => {
      const s = createServer();
      s.listen(0, "127.0.0.1", () => {
        const addr = s.address();
        if (addr === null || typeof addr === "string") throw new Error("expected a TCP address");
        s.close(() => resolve(addr.port));
      });
    })
  );

/** @param {Record<string, string>} [extraEnv] */
function startServer(extraEnv = {}) {
  return /** @type {Promise<import("node:child_process").ChildProcess>} */ (
    new Promise((resolve, reject) => {
      const child = spawn("node", [SERVER], {
        env: {
          ...process.env,
          PORT: String(port),
          COCKPIT_TOKEN: TOKEN,
          COCKPIT_CONFIG: join(tmp, "config.json"),
          COCKPIT_SERVER_CONFIG: join(tmp, "servers.json"),
          COCKPIT_TMUX_SOCKET: SOCKET,
          COCKPIT_SESSION_RECORDS: records,
          COCKPIT_CLAUDE_SESSIONS: join(tmp, "claude-sessions"),
          TMUX: "",
          TMUX_PANE: "",
          ...extraEnv,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      children.push(child);
      let out = "";
      child.stdout?.on("data", (d) => {
        out += d;
        if (out.includes("listening")) resolve(child);
      });
      child.on("error", reject);
      setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
    })
  );
}

const stopServer = (/** @type {import("node:child_process").ChildProcess} */ child) =>
  new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGTERM");
  });

const base = () => `http://127.0.0.1:${port}`;
/** @param {string} path @param {{ method?: string, body?: unknown, origin?: string | null, type?: string }} [options] */
const api = (path, { method = "GET", body, origin = base(), type = "application/json" } = {}) =>
  fetch(`${base()}${path}?t=${TOKEN}`, {
    method,
    headers: { ...(origin ? { origin } : {}), ...(body !== undefined ? { "content-type": type } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
const tmux = (/** @type {string[]} */ ...args) =>
  execFileSync("tmux", ["-L", SOCKET, ...args], { encoding: "utf8", env: { ...process.env, TMUX: "" } });
const recorded = () => {
  try {
    return JSON.parse(readFileSync(records, "utf8")).sessions;
  } catch {
    return {};
  }
};
/** @param {() => boolean | Promise<boolean>} cond */
const until = async (cond, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 80));
  }
  return false;
};

before(async () => {
  if (!hasTmux) return;
  tmp = mkdtempSync(join(tmpdir(), "cockpit-resume-it-"));
  records = join(tmp, "state", "sessions.json");
  mkdirSync(join(tmp, "ws", "proj"), { recursive: true });
  mkdirSync(join(tmp, "claude-sessions"));
  writeFileSync(
    join(tmp, "config.json"),
    JSON.stringify({
      root: join(tmp, "ws"),
      default: "sh",
      launchers: [{ id: "sh", label: "Shell", command: ["sh"] }],
    }),
  );
  port = await freePort();
  await startServer();
});

after(async () => {
  for (const child of children) if (child.exitCode === null) await stopServer(child);
  if (hasTmux) {
    try {
      tmux("kill-server");
    } catch {
      /* none running */
    }
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("the resume route refuses a foreign origin, a wrong content type and a bad name", { skip }, async () => {
  const post = (/** @type {object} */ opts) =>
    api("/api/terminals/resume", { method: "POST", body: { name: "cockpit-x-1" }, ...opts });
  assert.equal((await post({ origin: null })).status, 403, "no Origin");
  assert.equal((await post({ origin: "http://evil.example" })).status, 403, "foreign Origin");
  assert.equal((await post({ type: "text/plain" })).status, 415, "wrong content type");
  assert.equal((await api("/api/terminals/resume", { method: "POST", body: { name: "../etc" } })).status, 400);
  assert.equal((await post({})).status, 404, "nothing recorded");
});

test("launch records at once; a dead tmux server leaves it resumable; resume keeps the name; kill forgets", {
  skip,
}, async () => {
  const launched = await (await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "sh" } })).json();
  // Well inside the 10 s recording tick: only the record taken at launch can satisfy this.
  assert.ok(await until(() => launched.name in recorded(), 2000), "recorded as it launched");

  tmux("kill-server"); // a reboot, as far as tmux is concerned
  const listing = await (await api("/api/terminals")).json();
  assert.deepEqual(listing.terminals, []);
  assert.deepEqual(listing.ended, [
    { name: launched.name, dir: join(tmp, "ws", "proj"), label: launched.label, claude: false },
  ]);

  const resumed = await api("/api/terminals/resume", { method: "POST", body: { name: launched.name } });
  assert.equal(resumed.status, 200, await resumed.clone().text());
  assert.deepEqual(await resumed.json(), {
    name: launched.name,
    label: launched.label,
    resumed: true,
    conversation: false,
  });
  const after = await (await api("/api/terminals")).json();
  assert.deepEqual(
    after.terminals.map((/** @type {any} */ t) => [t.name, t.label]),
    [[launched.name, launched.label]],
  );
  assert.deepEqual(after.ended, []);

  assert.equal((await api("/api/terminals/kill", { method: "POST", body: { name: launched.name } })).status, 200);
  assert.equal(launched.name in recorded(), false, "killed on purpose: forgotten");
  assert.deepEqual((await (await api("/api/terminals")).json()).ended, []);
});

test("without shell access (a LAN bind) the route refuses and the list is empty", { skip }, async () => {
  const lanPort = port;
  port = await freePort();
  const lan = await startServer({ COCKPIT_HOST: "0.0.0.0" });
  try {
    assert.equal((await api("/api/terminals/resume", { method: "POST", body: { name: "cockpit-x-1" } })).status, 403);
    assert.deepEqual(await (await api("/api/terminals")).json(), { terminals: [], ended: [] });
  } finally {
    await stopServer(lan);
    port = lanPort;
  }
});

/** Attaches a page-like client to tmux session `name`; resolves its exit message when the attach ends. */
function attachUntilExit(/** @type {string} */ name) {
  let text = "";
  const exit = /** @type {Promise<{ type: string, serverGone: boolean }>} */ (
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/pty?kind=tmux&id=${name}&rows=24&cols=80&t=${TOKEN}`, {
        headers: { origin: base() },
      });
      ws.on("message", (data, binary) => {
        if (binary) text += data.toString();
        else resolve(JSON.parse(data.toString()));
      });
      ws.on("error", reject);
      ws.on("close", (code) =>
        reject(new Error(`closed ${code} with no exit message; screen: ${JSON.stringify(text.slice(-300))}`)),
      );
      setTimeout(
        () => reject(new Error(`no exit message in 10 s; screen: ${JSON.stringify(text.slice(-300))}`)),
        10_000,
      );
    })
  );
  /** Waits until the attached screen shows `pattern` (what the shell printed, not what was typed). */
  const shows = async (/** @type {RegExp} */ pattern) =>
    assert.ok(
      await until(() => pattern.test(text)),
      `screen never showed ${pattern}: ${JSON.stringify(text.slice(-300))}`,
    );
  return { exit, shows };
}

/** Runs `command` in tmux session `name` and waits until its output reaches the attached screen. */
async function runAndWait(
  /** @type {ReturnType<typeof attachUntilExit>} */ attached,
  /** @type {string} */ name,
  /** @type {string} */ marker,
) {
  tmux("send-keys", "-t", `=${name}:`, `echo ${marker}$((6*7))`, "Enter");
  await attached.shows(new RegExp(`${marker}42`));
}

test("an attach tells a dead tmux server from a session that ended (real tmux)", { skip }, async () => {
  const start = async () =>
    (await (await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "sh" } })).json()).name;
  // The tmux server is killed under an open attach: the pane is to stay.
  const first = await start();
  const killed = attachUntilExit(first);
  await runAndWait(killed, first, "up-a"); // attached and drawing
  tmux("kill-server");
  assert.equal((await killed.exit).serverGone, true);
  // The session's own shell exits: the pane closes as before.
  const second = await start();
  const exited = attachUntilExit(second);
  await runAndWait(exited, second, "up-b");
  // The launcher's command, then the login shell the cockpit leaves after it.
  tmux("send-keys", "-t", `=${second}:`, "exit", "Enter");
  await exited.shows(/command exited with status/);
  await runAndWait(exited, second, "login-shell");
  tmux("send-keys", "-t", `=${second}:`, "exit", "Enter");
  assert.equal((await exited.exit).serverGone, false);
});

test("the activity route reads a real terminal: idle, then running, behind the same guards", { skip }, async () => {
  const { name } = await (await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "sh" } })).json();
  const ask = async (/** @type {object} */ opts = {}) =>
    api("/api/terminals/activity", { method: "POST", body: { names: [name] }, ...opts });
  const running = async () => (await (await ask()).json()).running;
  try {
    assert.ok(await until(async () => JSON.stringify(await running()) === "{}"), "an idle shell");
    tmux("send-keys", "-t", `=${name}:`, "sleep 30", "Enter");
    assert.ok(await until(async () => (await running())[name]?.includes("sleep")), "the command it runs");
    assert.equal((await ask({ origin: "http://evil.example" })).status, 403, "foreign Origin");
    assert.equal((await ask({ body: { names: ["../etc"] } })).status, 400, "bad name");
    assert.equal((await api("/api/terminals/nope", { method: "POST", body: {} })).status, 404);
  } finally {
    await api("/api/terminals/kill", { method: "POST", body: { name } });
  }
});
