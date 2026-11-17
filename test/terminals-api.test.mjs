import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { after, test } from "node:test";
import { RequestError } from "../launcher.mjs";
import { createSessionRecords } from "../session-records.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

const root = realpathSync(mkdtempSync(join(tmpdir(), "terminals-api-")));
after(() => rmSync(root, { recursive: true, force: true }));
// Resume checks the program is on PATH: a stub `claude`, so the test needs no real Claude Code.
const bin = join(root, "bin");
mkdirSync(bin);
writeFileSync(join(bin, "claude"), "#!/bin/sh\nexit 0\n");
chmodSync(join(bin, "claude"), 0o755);
const savedPath = process.env.PATH;
process.env.PATH = `${bin}${delimiter}${savedPath ?? ""}`;
after(() => {
  process.env.PATH = savedPath;
});
const proj = join(root, "proj");
mkdirSync(proj);
const configPath = join(root, "config.json");
writeFileSync(
  configPath,
  JSON.stringify({
    root,
    default: "claude",
    launchers: [
      { id: "claude", label: "Claude", command: ["claude", "-w"] },
      { id: "missing", label: "Missing", command: ["no-such-program-for-terminals-api"] },
    ],
  }),
);
const NAME = "cockpit-proj-0001";
const SESSION = "00000000-0000-4000-8000-000000000001";
let serial = 0;

/** @param {string} name @param {string} [launcher] */
const session = (name, launcher = "claude") => ({
  name,
  purpose: "terminal",
  launcher,
  label: "Claude · proj",
  dir: proj,
  exited: false,
  created: 1,
});

/**
 * The API over a stub tmux that behaves like tmux (a launch adds a live session) and a real records
 * file. `guards: false` makes the request guards refuse.
 * @param {{ shellAccess?: boolean, guards?: boolean, gate?: Promise<unknown>, claudeDir?: string | null }} [opts]
 */
function setup({ shellAccess = true, guards = true, gate, claudeDir = null } = {}) {
  /** @type {any[]} */
  const live = [];
  const calls = { list: 0, launch: 0 };
  const tmux = {
    list: async () => {
      calls.list++;
      return live.map((t) => ({ ...t }));
    },
    launch: async (/** @type {any} */ target) => {
      calls.launch++;
      await gate;
      if (live.some((t) => t.name === target.name)) throw new Error("duplicate session");
      const started = {
        ...session(target.name ?? `cockpit-proj-${calls.launch}`, target.launcher.id),
        label: target.label ?? `${target.launcher.label} · proj`,
        dir: target.cwd,
      };
      live.push(started);
      return { name: started.name, label: started.label, command: target.launcher.command };
    },
    kill: async (/** @type {string} */ name) => {
      const index = live.findIndex((t) => t.name === name);
      if (index < 0) throw new RequestError("no such session", 404);
      live.splice(index, 1);
    },
  };
  const file = join(root, `records-${++serial}.json`);
  const records = createSessionRecords({ file });
  /** @type {{ status: number, body: any }[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath,
    tmux,
    records,
    claudeSessions: claudeDir,
    shellAccess,
    readJson: async (/** @type {any} */ req) => req.body,
    requireSameOriginJsonPost: () => {
      if (!guards) throw new RequestError("refused", 403);
    },
    requireShellAccess: () => {
      if (!shellAccess) throw new RequestError("terminals are disabled", 403);
    },
    sendJson: (_res, status, body) => sent.push({ status, body }),
  });
  const post = (/** @type {object} */ body) => /** @type {any} */ ({ body });
  return { api, live, calls, records, sent, post, file, res: /** @type {any} */ ({}) };
}

/** A terminal that ran, was recorded, and was lost with its tmux server. */
async function endedTerminal(opts = {}) {
  const t = setup(opts);
  t.live.push(session(NAME));
  await t.api.record();
  t.live.length = 0;
  return t;
}

test("recording keeps each terminal and the Claude conversation running in it", async () => {
  const claudeDir = join(root, "claude-sessions");
  mkdirSync(claudeDir, { recursive: true });
  writeFileSync(
    join(claudeDir, `${process.pid}.json`),
    JSON.stringify({ pid: process.pid, sessionId: SESSION, cwd: proj, tmux: `${NAME}:@1.%1`, startedAt: Date.now() }),
  );
  const t = await endedTerminal({ claudeDir });
  assert.deepEqual((await t.records.get(NAME))?.claude, { sessionId: SESSION, cwd: proj });
  await t.api.list(/** @type {any} */ ({}), t.res);
  assert.deepEqual(t.sent.at(-1)?.body, {
    terminals: [],
    ended: [{ name: NAME, dir: proj, label: "Claude · proj", claude: true }],
  });
});

test("resume starts the terminal again under its own name and label", async () => {
  const t = await endedTerminal();
  await t.api.resume(t.post({ name: NAME }), t.res);
  assert.equal(t.calls.launch, 1);
  assert.deepEqual(
    t.live.map((s) => [s.name, s.label, s.dir]),
    [[NAME, "Claude · proj", proj]],
  );
  assert.deepEqual(t.sent.at(-1)?.body, {
    name: NAME,
    label: "Claude · proj",
    command: ["claude", "-w"],
    resumed: true,
    conversation: false,
  });
});

test("a terminal that is still running is not started again", async () => {
  const t = await endedTerminal();
  t.live.push(session(NAME));
  await t.api.resume(t.post({ name: NAME }), t.res);
  assert.equal(t.calls.launch, 0);
  assert.equal(t.sent.at(-1)?.body.resumed, false);
});

test("two presses at once (two windows) start it once", async () => {
  /** @type {() => void} */
  let open = () => {};
  const gate = new Promise((resolve) => {
    open = () => resolve(undefined);
  });
  const t = await endedTerminal({ gate });
  const both = Promise.all([t.api.resume(t.post({ name: NAME }), t.res), t.api.resume(t.post({ name: NAME }), t.res)]);
  while (t.calls.launch === 0) await new Promise((resolve) => setTimeout(resolve, 5));
  open();
  await both;
  assert.equal(t.calls.launch, 1);
  assert.deepEqual(t.sent.map((s) => s.body.resumed).sort(), [false, true]);
});

test("resume refuses a bad name, an unrecorded terminal, and a program no longer on PATH", async () => {
  const t = await endedTerminal();
  await assert.rejects(t.api.resume(t.post({ name: "../etc" }), t.res), /bad session name/);
  await assert.rejects(t.api.resume(t.post({ name: "cockpit-never-seen" }), t.res), /nothing was recorded/);
  t.live.push(session("cockpit-proj-0002", "missing"));
  await t.api.record();
  t.live.length = 0;
  await assert.rejects(t.api.resume(t.post({ name: "cockpit-proj-0002" }), t.res), /was not found on PATH/);
  assert.equal(t.calls.launch, 0);
});

test("the request guards refuse before any record or tmux is read", async () => {
  const t = await endedTerminal({ guards: false });
  const listsBefore = t.calls.list;
  for (const route of [t.api.resume, t.api.kill, t.api.launch])
    await assert.rejects(
      route(t.post({ name: NAME, launcher: "claude" }), t.res),
      (err) => err instanceof RequestError && err.status === 403,
    );
  assert.equal(t.calls.list, listsBefore);
  assert.notEqual(await t.records.get(NAME), null, "nothing forgotten");
});

test("without shell access the list is empty, tmux is not asked, and nothing is recorded", async () => {
  const t = setup({ shellAccess: false });
  t.live.push(session(NAME));
  await t.api.list(/** @type {any} */ ({}), t.res);
  assert.deepEqual(t.sent.at(-1)?.body, { terminals: [], ended: [] });
  const stop = t.api.startRecording(5);
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();
  assert.equal(t.calls.list, 0);
  assert.equal(await t.records.get(NAME), null);
  await assert.rejects(
    t.api.resume(t.post({ name: NAME }), t.res),
    (err) => err instanceof RequestError && err.status === 403,
  );
});

test("killing a terminal forgets it; a failed kill keeps the record", async () => {
  const t = await endedTerminal();
  await assert.rejects(
    t.api.kill(t.post({ name: NAME }), t.res),
    (err) => err instanceof RequestError && err.status === 404,
  );
  assert.notEqual(await t.records.get(NAME), null);
  t.live.push(session(NAME));
  await t.api.kill(t.post({ name: NAME }), t.res);
  assert.equal(await t.records.get(NAME), null);
});

test("how an attach ended: the tmux server went, or the session ended by itself (and is forgotten)", async () => {
  const t = await endedTerminal();
  /** @param {string} output */
  const ended = async (output) => {
    const stream = new EventEmitter();
    const done = t.api.watchAttach(/** @type {any} */ (stream), NAME);
    for (const chunk of [`some output\r\n${"x".repeat(400)}`, output]) stream.emit("data", Buffer.from(chunk));
    return done();
  };
  assert.equal(await ended("\x1b[?1049l[server exited]\r\n"), true, "kill-server / SIGTERM");
  assert.equal(await ended("[server exited unexpectedly]\n"), true, "SIGKILL");
  assert.notEqual(await t.records.get(NAME), null, "a lost server keeps the record");
  assert.equal(await ended("[detached (from session cockpit-proj-0001)]\r\n"), false);
  assert.notEqual(await t.records.get(NAME), null, "a detach keeps the record");
  assert.equal(await ended("\x1b[?1049l[exited]\r\n"), false, "an exit");
  assert.equal(await t.records.get(NAME), null, "an exit forgets the terminal");
});

test("a records file that cannot be trusted is logged and left alone, and the list still answers", async () => {
  const t = await endedTerminal();
  writeFileSync(t.file, JSON.stringify({ v: 99 }));
  /** @type {string[]} */
  const logged = [];
  const original = console.error;
  console.error = (/** @type {unknown} */ m) => void logged.push(String(m));
  try {
    await t.api.list(/** @type {any} */ ({}), t.res);
  } finally {
    console.error = original;
  }
  assert.deepEqual(t.sent.at(-1)?.body, { terminals: [], ended: [] });
  assert.match(logged.join("\n"), /another cockpit version/);
  assert.equal(JSON.parse(readFileSync(t.file, "utf8")).v, 99, "left alone");
});
