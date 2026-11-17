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
const FIXTURE = JSON.parse(readFileSync(new URL("./fixtures/claude_session_file.json", import.meta.url), "utf8"));
/** Claude Code's session file for a conversation running in `name` (the capture, values replaced). */
const claudeFile = (/** @type {string} */ dir, /** @type {string} */ name, /** @type {string} */ cwd) =>
  writeFileSync(
    join(dir, `${process.pid}.json`),
    JSON.stringify({
      ...FIXTURE,
      pid: process.pid,
      sessionId: SESSION,
      cwd,
      tmux: `${name}:@1.%1`,
      startedAt: Date.now(),
    }),
  );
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
 * @param {{ shellAccess?: boolean, guards?: boolean, gate?: Promise<unknown>, claudeDir?: string | null, file?: string }} [opts]
 */
function setup({
  shellAccess = true,
  guards = true,
  gate,
  claudeDir = null,
  file = join(root, `records-${++serial}.json`),
} = {}) {
  /** @type {any[]} */
  const live = [];
  const calls = { list: 0, launch: 0 };
  /** @type {any[]} */
  const launches = [];
  const tmux = {
    list: async () => {
      calls.list++;
      return live.map((t) => ({ ...t }));
    },
    launch: async (/** @type {any} */ target) => {
      calls.launch++;
      launches.push(target);
      await gate;
      if (live.some((t) => t.name === target.name)) throw new Error("duplicate session");
      const started = {
        ...session(target.name ?? `cockpit-proj-${calls.launch}`, target.launcher.id),
        label: target.label ?? `${target.launcher.label} · proj`,
        dir: target.cwd,
      };
      live.push(started);
      return { name: started.name, label: started.label };
    },
    kill: async (/** @type {string} */ name) => {
      const index = live.findIndex((t) => t.name === name);
      if (index < 0) throw new RequestError("no such session", 404);
      live.splice(index, 1);
    },
  };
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
    drainMs: 50,
  });
  const post = (/** @type {object} */ body) => /** @type {any} */ ({ body });
  return { api, live, calls, launches, records, sent, post, file, res: /** @type {any} */ ({}) };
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
  claudeFile(claudeDir, NAME, proj);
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
  assert.deepEqual(t.launches[0].launcher.command, ["claude", "-w"], "no conversation: as configured");
  assert.deepEqual(t.sent.at(-1)?.body, { name: NAME, label: "Claude · proj", resumed: true, conversation: false });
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
  for (let waited = 0; t.calls.launch === 0; waited += 5) {
    assert.ok(waited < 2000, "the first press reached tmux");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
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

test("resuming a terminal with a conversation runs claude --resume in its worktree", async () => {
  const claudeDir = join(root, "claude-sessions-2");
  const worktree = join(proj, ".claude", "worktrees", "wt");
  mkdirSync(claudeDir, { recursive: true });
  mkdirSync(worktree, { recursive: true });
  claudeFile(claudeDir, NAME, worktree);
  const t = await endedTerminal({ claudeDir });
  await t.api.resume(t.post({ name: NAME }), t.res);
  assert.equal(t.launches[0].cwd, worktree);
  assert.deepEqual(t.launches[0].launcher.command, ["claude", "--resume", SESSION]);
  assert.equal(t.sent.at(-1)?.body.conversation, true);
});

test("how an attach ended: only a confirmed death of the tmux server keeps the pane", async () => {
  const t = await endedTerminal();
  /** @param {string[]} chunks */
  const ended = async (chunks) => {
    const stream = new EventEmitter();
    const done = t.api.watchAttach(/** @type {any} */ (stream), NAME);
    for (const chunk of chunks) stream.emit("data", Buffer.from(chunk));
    stream.emit("end");
    return done();
  };
  const screen = `some output\r\n${"x".repeat(400)}`;
  assert.equal(await ended([screen, "\x1b[?1049l[server exited]\r\n"]), true, "kill-server / SIGTERM");
  assert.equal(await ended([screen, "[server exited unexpectedly]\n"]), true, "SIGKILL");
  assert.equal(await ended([screen, "\x1b[?1049l[exited]\r\n"]), false, "the session ended by itself");
  assert.equal(
    await ended(["cat notes: [server exited] means the server died\r\n$ exit\r\n", "[exited]\r\n"]),
    false,
    "screen text earlier",
  );
  t.live.push(session(NAME));
  assert.equal(await ended([screen, "[server exited]\r\n"]), false, "tmux still has the session");
  t.live.length = 0;
  assert.notEqual(await t.records.get(NAME), null, "no ending forgets a record");
});

test("the client's last words may arrive after its exit: the verdict waits for the output to end", async () => {
  const t = await endedTerminal();
  const stream = new EventEmitter();
  const done = t.api.watchAttach(/** @type {any} */ (stream), NAME);
  const verdict = done(); // the process exited first
  stream.emit("data", Buffer.from("[server exited]\r\n"));
  stream.emit("end");
  assert.equal(await verdict, true);
});

test("a terminal that disappears is never forgotten for it (tmux died, or a shutdown ends them one by one)", async () => {
  const t = await endedTerminal();
  const other = session("cockpit-proj-0009");
  t.live.push(session(NAME), other);
  await t.api.record();
  t.live.splice(0, 1); // NAME gone, tmux running on with `other`
  for (let pass = 0; pass < 3; pass++) await t.api.record();
  assert.notEqual(await t.records.get(NAME), null);
});

test("record passes run one at a time", async () => {
  let inFlight = 0;
  let most = 0;
  const tmuxList = async () => {
    inFlight++;
    most = Math.max(most, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 10));
    inFlight--;
    return [];
  };
  const api = createTerminalsApi({
    configPath,
    tmux: { list: tmuxList, launch: async () => ({ name: "", label: "" }), kill: async () => {} },
    records: createSessionRecords({ file: join(root, `records-${++serial}.json`) }),
    claudeSessions: null,
    shellAccess: true,
    readJson: async () => ({}),
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: () => {},
  });
  await Promise.all([api.record(), api.record(), api.record()]);
  assert.equal(most, 1);
});

test("with records turned off (a test's tmux socket), recording never asks tmux", async () => {
  let asked = 0;
  const off = createTerminalsApi({
    configPath,
    tmux: {
      list: async () => {
        asked++;
        return [];
      },
      launch: async () => ({ name: "", label: "" }),
      kill: async () => {},
    },
    records: createSessionRecords({ file: null }),
    claudeSessions: null,
    shellAccess: true,
    readJson: async () => ({}),
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: () => {},
  });
  await off.record();
  const stop = off.startRecording(5);
  await new Promise((resolve) => setTimeout(resolve, 30));
  stop();
  assert.equal(asked, 0);
});

test("the same trouble is logged once until it clears", async () => {
  const t = await endedTerminal();
  writeFileSync(t.file, JSON.stringify({ v: 99 }));
  /** @type {string[]} */
  const logged = [];
  const original = console.error;
  console.error = (/** @type {unknown} */ m) => void logged.push(String(m));
  try {
    await t.api.list(/** @type {any} */ ({}), t.res);
    await t.api.list(/** @type {any} */ ({}), t.res);
    await t.api.record();
    assert.equal(logged.length, 1, "one line for one trouble");
    writeFileSync(t.file, JSON.stringify({ v: 1, sessions: {} }));
    await t.api.record(); // clears
    writeFileSync(t.file, JSON.stringify({ v: 99 }));
    await t.api.list(/** @type {any} */ ({}), t.res);
    assert.equal(logged.length, 2, "logged again once it came back");
  } finally {
    console.error = original;
  }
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

test("/api/launchers serves only a clean appearance, and reports what was dropped", async () => {
  const hostile = join(root, "config-hostile.json");
  writeFileSync(
    hostile,
    JSON.stringify({
      root,
      default: "claude",
      launchers: [{ id: "claude", label: "Claude", command: ["claude"] }],
      appearance: { fontFamily: 'Evil"; } body { display: none', fontSize: 99 },
    }),
  );
  /** @type {any[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath: hostile,
    tmux: { list: async () => [], launch: async () => ({ name: "", label: "" }), kill: async () => {} },
    records: createSessionRecords({ file: null }),
    claudeSessions: null,
    shellAccess: true,
    readJson: async () => ({}),
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: (_res, _status, body) => sent.push(body),
  });
  await api.launchers(/** @type {any} */ ({}), /** @type {any} */ ({}));
  assert.deepEqual(sent[0].appearance, { fontFamily: null, fontSize: null });
  assert.equal(
    sent[0].warnings.filter((/** @type {string} */ w) => w.startsWith("appearance.")).length,
    2,
    "both dropped values are reported",
  );
});
