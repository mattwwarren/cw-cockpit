// End-to-end: real server process + real tmux on an isolated socket. Skipped
// when tmux is missing. Never touches a user tmux server (private socket) and
// never touches your real config (COCKPIT_CONFIG points at a temp file).

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const HERE = dirname(fileURLToPath(import.meta.url));
const SERVER = join(HERE, "..", "server.mjs");

let hasTmux = true;
try {
  execFileSync("tmux", ["-V"], { stdio: "ignore" });
} catch {
  hasTmux = false;
}
const skip = hasTmux ? false : "tmux not installed";

const SOCKET = `cw-cockpit-test-${randomBytes(3).toString("hex")}`;
const TOKEN = randomBytes(8).toString("hex");
let tmp;
let root;
let configPath;
let port;
const servers = [];

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") throw new Error("expected a TCP address");
      s.close(() => resolve(addr.port));
    });
  });

function startServer(extraEnv = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("node", [SERVER], {
      env: {
        ...process.env,
        PORT: String(port),
        COCKPIT_TOKEN: TOKEN,
        COCKPIT_CONFIG: configPath,
        COCKPIT_SERVER_CONFIG: join(tmp, "servers.json"),
        COCKPIT_TMUX_SOCKET: SOCKET,
        // No UTF-8 locale, like a CI runner, a container, or a desktop-launched app.
        // Without `tmux -u`, tmux replaces non-ASCII output (and control separators) with "_".
        LANG: "C",
        LC_ALL: "C",
        // Started from inside a tmux pane (the cockpit's own terminals): tmux clients refuse to
        // attach with "sessions should be nested with care" unless the server strips these.
        TMUX: "/tmp/fake-tmux-socket,1,0",
        TMUX_PANE: "%0",
        ...extraEnv,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    servers.push(child);
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
      if (out.includes("listening")) resolve(child);
    });
    child.on("error", reject);
    setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
  });
}

const stopServer = (child) =>
  new Promise((resolve) => {
    child.once("exit", resolve);
    child.kill("SIGTERM");
  });

const base = () => `http://127.0.0.1:${port}`;
/**
 * @param {string} path
 * @param {{ method?: string, body?: unknown, origin?: string | null, type?: string, token?: string }} [options]
 */
const api = (path, { method = "GET", body, origin = base(), type = "application/json", token = TOKEN } = {}) =>
  fetch(`${base()}${path}${path.includes("?") ? "&" : "?"}t=${token}`, {
    method,
    headers: { ...(origin ? { origin } : {}), ...(body !== undefined ? { "content-type": type } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

function attach(name, { origin = base() } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/pty?kind=tmux&id=${name}&rows=24&cols=80&t=${TOKEN}`, {
      headers: { origin },
    });
    const session = { ws, text: "", exit: null };
    ws.on("message", (d, isBinary) => {
      if (isBinary) session.text += d.toString("utf8");
      else session.exit = JSON.parse(d.toString());
    });
    ws.on("open", () => resolve(session));
    ws.on("unexpected-response", () => resolve(null));
    ws.on("error", () => resolve(null));
  });
}

const until = async (cond, ms = 6000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await new Promise((r) => setTimeout(r, 80));
  }
  return false;
};

before(async () => {
  if (!hasTmux) return;
  tmp = mkdtempSync(join(tmpdir(), "cockpit-it-"));
  root = join(tmp, "ws");
  mkdirSync(join(root, "proj", "sub"), { recursive: true });
  configPath = join(tmp, "config.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      root,
      default: "echo",
      launchers: [
        { id: "echo", label: "Echo", command: ["cat", "-v"] }, // echoes input, shows ^B literally
        { id: "ghost", label: "Ghost", command: ["definitely-not-a-real-binary-xyz"] },
      ],
    }),
  );
  port = await freePort();
  await startServer();
});

after(() => {
  for (const s of servers) s.kill("SIGKILL");
  if (hasTmux) {
    try {
      execFileSync("tmux", ["-L", SOCKET, "kill-server"], { stdio: "ignore" });
    } catch {
      /* none running */
    }
  }
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("API guards: token, origin, content type, bad input", { skip }, async () => {
  assert.equal((await api("/api/launchers", { token: "wrong" })).status, 403);
  const post = (body, opts) => api("/api/launch", { method: "POST", body, ...opts });
  assert.equal((await post({ path: "proj", launcher: "echo" }, { origin: null })).status, 403, "no Origin");
  assert.equal(
    (await post({ path: "proj", launcher: "echo" }, { origin: "http://evil.example" })).status,
    403,
    "foreign Origin",
  );
  assert.equal(
    (await post({ path: "proj", launcher: "echo" }, { type: "text/plain" })).status,
    415,
    "wrong content type",
  );
  assert.equal((await post({ path: "..", launcher: "echo" })).status, 403, "path traversal");
  assert.equal((await post({ path: "/etc", launcher: "echo" })).status, 400, "absolute path");
  assert.equal((await post({ path: "proj", launcher: "rm -rf" })).status, 400, "unknown launcher");
  assert.equal((await post({ path: "proj", launcher: "ghost" })).status, 400, "command not on PATH");
  assert.equal(
    (await post({ path: "proj", command: ["sh"] })).status,
    400,
    "client-supplied command is ignored (no launcher id)",
  );
});

test("launchers + tree endpoints describe the workspace", { skip }, async () => {
  const l = await (await api("/api/launchers")).json();
  assert.equal(l.default, "echo");
  assert.deepEqual(
    l.launchers.map((x) => [x.id, x.available]),
    [
      ["echo", true],
      ["ghost", false],
    ],
  );
  assert.equal(l.shellAccess, true);
  const t = await (await api("/api/tree?path=")).json();
  assert.deepEqual(
    t.entries.map((e) => e.name),
    ["proj"],
  );
  assert.equal((await api("/api/tree?path=../..")).status, 403);
});

test("server commands are independently configured, guarded and tagged", { skip }, async () => {
  assert.deepEqual((await (await api("/api/servers")).json()).servers, []);
  const initial = await (await api("/api/server-config")).json();
  assert.deepEqual(JSON.parse(initial.text).servers, []);
  const text = JSON.stringify({
    root,
    servers: [{ id: "aux", label: "Auxiliary", command: ["cat", "-v"], path: "proj" }],
  });
  const request = { method: "POST", body: { text } };
  assert.equal((await api("/api/server-config/validate", { ...request, origin: null })).status, 403);
  assert.equal((await api("/api/server-config", { ...request, origin: "http://evil.example" })).status, 403);
  assert.equal((await api("/api/server-config", request)).status, 200);
  assert.deepEqual(
    (await (await api("/api/servers")).json()).servers.map((s) => s.id),
    ["aux"],
  );
  assert.equal(
    (await api("/api/servers/launch", { method: "POST", body: { server: "echo" } })).status,
    400,
    "launcher ids cannot launch in server drawer",
  );
  assert.equal((await api("/api/servers/launch", { method: "POST", body: { command: ["sh"] } })).status, 400);
  assert.equal(
    (await api("/api/servers/launch", { method: "POST", body: { server: "aux" }, origin: null })).status,
    403,
  );
  const launched = await api("/api/servers/launch", {
    method: "POST",
    body: { server: "aux", path: "/etc", command: ["sh"] },
  });
  assert.equal(launched.status, 200, await launched.clone().text());
  const { name } = await launched.json();
  const session = (await (await api("/api/terminals")).json()).terminals.find((s) => s.name === name);
  assert.equal(session.purpose, "server");
  assert.equal(session.dir, join(root, "proj"));
  const attached = await attach(name);
  assert.ok(attached);
  attached.ws.send(JSON.stringify({ type: "input", data: "server-output\r" }));
  assert.ok(await until(() => attached.text.includes("server-output")));
  attached.ws.close();
  await api("/api/terminals/kill", { method: "POST", body: { name } });
});

test("launch -> attach -> detach -> server restart -> reattach: the session persists", { skip }, async () => {
  const res = await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "echo" } });
  assert.equal(res.status, 200, await res.clone().text());
  const { name, label } = await res.json();
  assert.match(name, /^cockpit-proj-[0-9a-f]{4}$/);
  assert.equal(label, "Echo · proj");

  const listed = (await (await api("/api/terminals")).json()).terminals;
  assert.ok(
    listed.some(
      (s) => s.name === name && s.launcher === "echo" && s.dir.endsWith("/proj") && s.label === "Echo · proj",
    ),
  );

  // attach, type, check echo; ^B must reach the program (prefix key is unbound)
  const a = await attach(name);
  assert.ok(a, "attach opens");
  a.ws.send(JSON.stringify({ type: "input", data: "hello-persist\r" }));
  a.ws.send(JSON.stringify({ type: "input", data: "\u0002\r" }));
  assert.ok(
    await until(() => a.text.includes("hello-persist")),
    `echo missing in: ${JSON.stringify(a.text.slice(-200))}`,
  );
  assert.ok(await until(() => a.text.includes("^B")), "Ctrl-B reached the program instead of being eaten by tmux");
  a.ws.send(JSON.stringify({ type: "resize", rows: 30, cols: 100 }));
  const before = a.text.length;
  assert.ok(await until(() => a.text.length > before), "resize redraws");

  // detach: closing the socket must not end the session
  a.ws.close();
  await new Promise((r) => setTimeout(r, 400));
  assert.ok(
    (await (await api("/api/terminals")).json()).terminals.some((s) => s.name === name),
    "survives detach",
  );

  // restart the cockpit server: tmux holds the PTY, so the session survives
  await stopServer(servers[0]);
  servers[0] = await startServer();
  assert.ok(
    (await (await api("/api/terminals")).json()).terminals.some((s) => s.name === name),
    "survives server restart",
  );

  const b = await attach(name);
  assert.ok(b, "reattach opens");
  assert.ok(await until(() => b.text.includes("hello-persist")), "earlier output is still on screen after reattach");
  b.ws.close();

  // end it explicitly
  const kill = await api("/api/terminals/kill", { method: "POST", body: { name } });
  assert.equal(kill.status, 200);
  assert.ok(!(await (await api("/api/terminals")).json()).terminals.some((s) => s.name === name), "gone after kill");
  assert.equal((await api("/api/terminals/kill", { method: "POST", body: { name } })).status, 404);
  assert.equal(
    (await api("/api/terminals/kill", { method: "POST", body: { name: "cockpit-x; kill-server" } })).status,
    400,
  );
});

test("tmux attach refuses a foreign Origin and malformed names", { skip }, async () => {
  assert.equal(await attach("cockpit-x-0000", { origin: "http://evil.example" }), null);
  assert.equal(await attach("not-ours"), null);
  assert.equal(await attach("cockpit-../x"), null);
});

test("non-loopback bind refuses launch, list, kill and tmux attach unless explicitly allowed", { skip }, async () => {
  const lanPort = await freePort();
  const saved = port;
  port = lanPort;
  // 0.0.0.0 is non-loopback; requests still arrive as 127.0.0.1:<port>, which is in the Host allowlist.
  const child = await startServer({ COCKPIT_HOST: "0.0.0.0" });
  try {
    const l = await (await api("/api/launchers")).json();
    assert.equal(l.shellAccess, false);
    assert.equal((await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "echo" } })).status, 403);
    assert.equal((await api("/api/terminals/kill", { method: "POST", body: { name: "cockpit-a-0000" } })).status, 403);
    assert.deepEqual((await (await api("/api/terminals")).json()).terminals, []);
    assert.equal(await attach("cockpit-a-0000"), null);
    assert.equal((await api("/api/server-config")).status, 403);
    assert.equal((await api("/api/server-config/validate", { method: "POST", body: { text: "{}" } })).status, 403);
    assert.equal((await api("/api/server-config", { method: "POST", body: { text: "{}" } })).status, 403);
    assert.equal((await api("/api/servers/launch", { method: "POST", body: { server: "aux" } })).status, 403);
  } finally {
    await stopServer(child);
    servers.splice(servers.indexOf(child), 1);
    port = saved;
  }
});

// ---- config editor API (a second server per test, each with its own config file) ----

async function withServer(extraEnv, fn) {
  const saved = port;
  port = await freePort();
  const child = await startServer(extraEnv);
  try {
    await fn();
  } finally {
    await stopServer(child);
    servers.splice(servers.indexOf(child), 1);
    port = saved;
  }
}

const cfgText = (extra = {}) =>
  JSON.stringify({ root, default: "t", launchers: [{ id: "t", label: "T", command: null }], ...extra }, null, 2);

test("config editor API: template, validate (no write), save, reflected without restart, one backup", {
  skip,
}, async () => {
  const file = join(tmp, "editor", "config.json");
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    const state = await (await api("/api/config")).json();
    assert.equal(state.exists, false);
    assert.equal(state.path, file);
    assert.equal(state.text, state.defaultText);

    const bad = await (await api("/api/config/validate", { method: "POST", body: { text: "{ nope" } })).json();
    assert.equal(bad.ok, false);
    const ok = await (await api("/api/config/validate", { method: "POST", body: { text: cfgText() } })).json();
    assert.equal(ok.ok, true);
    assert.equal(ok.summary.default, "t");
    assert.throws(() => statSync(file), /ENOENT/, "validate must never write");

    const saved = await api("/api/config", { method: "POST", body: { text: cfgText() } });
    assert.equal(saved.status, 200);
    assert.equal((await saved.json()).saved, true);
    assert.equal(readFileSync(file, "utf8"), `${cfgText()}\n`);
    assert.equal(statSync(file).mode & 0o777, 0o600);

    const launchers = await (await api("/api/launchers")).json();
    assert.deepEqual(
      launchers.launchers.map((l) => l.id),
      ["t"],
    );
    assert.equal(launchers.default, "t");
    assert.deepEqual(launchers.warnings, []);

    const second = cfgText({ launchers: [{ id: "t", label: "T2", command: null }] });
    assert.equal((await api("/api/config", { method: "POST", body: { text: second } })).status, 200);
    assert.equal(readFileSync(`${file}.bak`, "utf8"), `${cfgText()}\n`);
    assert.equal((await (await api("/api/config")).json()).text, `${second}\n`);
  });
});

test("config editor API: an invalid save is a 400 with the problems and leaves the file untouched", {
  skip,
}, async () => {
  const file = join(tmp, "editor-invalid", "config.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, cfgText());
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    const res = await api("/api/config", { method: "POST", body: { text: cfgText({ lauchers: [] }) } });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.saved, false);
    assert.match(body.problems.join(" | "), /unknown key "lauchers"/);
    assert.equal(readFileSync(file, "utf8"), cfgText(), "file untouched");
    assert.throws(() => statSync(`${file}.bak`), /ENOENT/, "no backup for a rejected save");

    const missingText = await api("/api/config", { method: "POST", body: {} });
    assert.equal(missingText.status, 400);
  });
});

test("config editor API guards: token, origin, content type, body size", { skip }, async () => {
  const file = join(tmp, "editor-guards", "config.json");
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    assert.equal((await api("/api/config", { token: "wrong" })).status, 403);
    const save = (opts) => api("/api/config", { method: "POST", body: { text: cfgText() }, ...opts });
    assert.equal((await save({ origin: null })).status, 403, "no Origin");
    assert.equal((await save({ origin: "http://evil.example" })).status, 403, "foreign Origin");
    assert.equal((await save({ type: "text/plain" })).status, 415, "wrong content type");
    const big = await api("/api/config", { method: "POST", body: { text: "x".repeat(300 * 1024) } });
    assert.equal(big.status, 413, "oversized body");
    assert.throws(() => statSync(file), /ENOENT/, "nothing was written by any rejected request");
  });
});

test("config editor API: refused on a non-loopback bind (it defines what the launcher runs)", { skip }, async () => {
  const file = join(tmp, "editor-lan", "config.json");
  await withServer({ COCKPIT_CONFIG: file, COCKPIT_HOST: "0.0.0.0" }, async () => {
    assert.equal((await api("/api/config")).status, 403);
    assert.equal((await api("/api/config", { method: "POST", body: { text: cfgText() } })).status, 403);
    assert.equal((await api("/api/config/validate", { method: "POST", body: { text: cfgText() } })).status, 403);
    assert.throws(() => statSync(file), /ENOENT/);
  });
});

test("a symlinked root: the server reports the resolved root, and a session's directory matches that form", {
  skip,
}, async () => {
  // tmux records a session's directory as a realpath. A UI that turns it back into a
  // root-relative path (to split "in the same directory") must match the resolved root too,
  // or splits silently land in the workspace root. Symlinks in the root are normal on macOS.
  const link = join(tmp, "ws-link");
  symlinkSync(root, link);
  const file = join(tmp, "editor-symlink", "config.json");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ root: link, default: "echo", launchers: [{ id: "echo", label: "Echo", command: ["cat", "-v"] }] }),
  );
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    const info = await (await api("/api/launchers")).json();
    assert.equal(info.root, link, "the configured root is reported as configured");
    assert.equal(info.rootReal, realpathSync(root));
    assert.notEqual(info.rootReal, info.root);

    const res = await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "echo" } });
    assert.equal(res.status, 200, await res.clone().text());
    const { name } = await res.json();
    const term = (await (await api("/api/terminals")).json()).terminals.find((x) => x.name === name);
    assert.ok(term.dir.startsWith(`${info.rootReal}/`), `${term.dir} should sit under the resolved root`);
    assert.ok(!term.dir.startsWith(`${info.root}/`), "and not under the symlinked path");
    await api("/api/terminals/kill", { method: "POST", body: { name } });
  });
});

test("a single-element command runs by direct exec, never through a shell", { skip }, async () => {
  // tmux hands a command given as ONE argument to a shell, which would split "my tool" into
  // `my` with argument `tool`. Direct exec runs the program actually named "my tool".
  const binDir = join(tmp, "bin-with-space");
  mkdirSync(binDir, { recursive: true });
  const exe = join(binDir, "my tool");
  writeFileSync(exe, "#!/bin/sh\necho DIRECT-EXEC-OK\nsleep 5\n");
  chmodSync(exe, 0o755);
  const file = join(tmp, "direct-exec", "config.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({ root, default: "sp", launchers: [{ id: "sp", label: "Space", command: [exe] }] }),
  );
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    const res = await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "sp" } });
    assert.equal(res.status, 200, await res.clone().text());
    const { name } = await res.json();
    let screen = "";
    const seen = await until(() => {
      screen = execFileSync("tmux", ["-L", SOCKET, "capture-pane", "-p", "-t", `=${name}:`], { encoding: "utf8" });
      return screen.includes("DIRECT-EXEC-OK");
    });
    assert.ok(
      seen,
      `the program named "my tool" should have run directly; pane shows: ${JSON.stringify(screen.trim())}`,
    );
    await api("/api/terminals/kill", { method: "POST", body: { name } });
  });
});

test("a preset whose own PATH omits /usr/bin still launches (env is found by absolute path)", { skip }, async () => {
  // Behavior check: a single-element preset whose env sets PATH to one directory still launches.
  // (A reviewer feared a bare `env` would then be unfindable; that could not be reproduced on
  // tmux 3.7, so this does not distinguish /usr/bin/env from env. It guards the behavior.)
  const binDir = join(tmp, "bin-restricted");
  mkdirSync(binDir, { recursive: true });
  const exe = join(binDir, "mytool2");
  writeFileSync(exe, "#!/bin/sh\necho RESTRICTED-PATH-OK\nsleep 5\n");
  chmodSync(exe, 0o755);
  const file = join(tmp, "restricted-path", "config.json");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(
    file,
    JSON.stringify({
      root,
      default: "rp",
      launchers: [{ id: "rp", label: "Restricted", command: [exe], env: { PATH: binDir } }],
    }),
  );
  await withServer({ COCKPIT_CONFIG: file }, async () => {
    const res = await api("/api/launch", { method: "POST", body: { path: "proj", launcher: "rp" } });
    assert.equal(res.status, 200, await res.clone().text());
    const { name } = await res.json();
    let screen = "";
    const seen = await until(() => {
      screen = execFileSync("tmux", ["-L", SOCKET, "capture-pane", "-p", "-t", `=${name}:`], { encoding: "utf8" });
      return screen.includes("RESTRICTED-PATH-OK");
    });
    assert.ok(seen, `launch with PATH=${binDir} only should work; pane shows ${JSON.stringify(screen.trim())}`);
    await api("/api/terminals/kill", { method: "POST", body: { name } });
  });
});

test("an immediately exiting server retains diagnostics, exit status, and a reconnectable pane", { skip }, async () => {
  writeFileSync(
    join(tmp, "servers.json"),
    JSON.stringify({
      root,
      servers: [
        {
          id: "failure",
          label: "Failure",
          command: ["python3", "-c", "import sys; print('diagnostic-before-exit', flush=True); sys.exit(7)"],
        },
      ],
    }),
  );
  const response = await api("/api/servers/launch", { method: "POST", body: { server: "failure" } });
  assert.equal(response.status, 200, await response.clone().text());
  const { name } = await response.json();
  assert.ok(
    await until(async () => {
      const { terminals } = await (await api("/api/terminals")).json();
      return terminals.some((s) => s.name === name && s.exited && s.exitCode === 7);
    }, 30000),
    "exit code is reported rather than a running status",
  );
  for (let i = 0; i < 2; i++) {
    const connection = await attach(name);
    assert.ok(connection);
    assert.ok(
      await until(() => connection.text.includes("diagnostic-before-exit")),
      `output survives attach and reconnect: ${JSON.stringify(connection.text)}`,
    );
    assert.ok(!connection.text.includes("can't find session"));
    connection.ws.close();
  }
  await api("/api/terminals/kill", { method: "POST", body: { name } });
});
