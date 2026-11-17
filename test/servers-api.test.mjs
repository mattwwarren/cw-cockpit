import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { RequestError } from "../launcher.mjs";
import { createServersApi, runningServer } from "../servers-api.mjs";

/** @param {Partial<import("../servers-api.mjs").TmuxSession>} over */
const session = (over) => ({
  name: "cockpit-workspace-1bba",
  purpose: "server",
  launcher: "dev-queue",
  label: "cw dev-queue · workspace",
  dir: "/w",
  exited: false,
  ...over,
});

test("runningServer finds the live session of that server command in that directory", () => {
  const live = session({});
  assert.equal(runningServer([live], "dev-queue", "/w"), live);
});

test("runningServer ignores exited copies, other commands, other directories and terminals", () => {
  const sessions = [
    session({ name: "cockpit-workspace-0a32", exited: true }),
    session({ name: "cockpit-workspace-558a", launcher: "pr-channel" }),
    session({ name: "cockpit-other-1111", dir: "/w/other" }),
    session({ name: "cockpit-workspace-3626", purpose: "terminal" }),
  ];
  assert.equal(runningServer(sessions, "dev-queue", "/w"), null);
});

test("runningServer picks the live copy among dead ones left by failed starts", () => {
  const live = session({ name: "cockpit-workspace-1bba" });
  const sessions = [
    session({ name: "cockpit-workspace-0a32", exited: true }),
    live,
    session({ name: "cockpit-workspace-8534", exited: true }),
  ];
  assert.equal(runningServer(sessions, "dev-queue", "/w"), live);
});

// ---- the API, with a real config file and a stub tmux ----

const root = realpathSync(mkdtempSync(join(tmpdir(), "servers-api-")));
after(() => rmSync(root, { recursive: true, force: true }));
const configPath = join(root, "servers.json");
writeFileSync(
  configPath,
  JSON.stringify({
    root,
    servers: [
      { id: "dev-queue", label: "cw dev-queue", command: ["sh"] },
      { id: "gone", label: "Gone", command: ["no-such-program-for-servers-api-test"] },
    ],
  }),
);

/**
 * @param {{ sessions?: ReturnType<typeof session>[], shellAccess?: boolean, listFails?: boolean, launchDelayMs?: number }} [opts]
 */
function makeApi({ sessions = [], shellAccess = true, listFails = false, launchDelayMs = 0 } = {}) {
  const calls = { list: 0, launch: 0, relaunch: 0 };
  const tmux = {
    async list() {
      calls.list++;
      if (listFails) throw new Error("tmux exploded");
      return sessions;
    },
    /** @param {{ cwd: string }} target */
    async launch(target) {
      calls.launch++;
      await new Promise((resolve) => setTimeout(resolve, launchDelayMs));
      return { name: `cockpit-new-${calls.launch}`, label: `started in ${target.cwd}` };
    },
    async relaunchServer() {
      calls.relaunch++;
    },
  };
  /** @type {unknown[]} */
  const sent = [];
  const api = createServersApi({
    configPath,
    tmux,
    shellAccess,
    readJson: async (/** @type {any} */ req) => req.body,
    requireSameOriginJsonPost: (/** @type {any} */ req) => {
      if (req.foreign) throw new RequestError("cross-origin request refused", 403);
    },
    requireShellAccess: () => {
      if (!shellAccess) throw new RequestError("terminals are disabled", 403);
    },
    sendJson: (_res, status, body) => sent.push({ status, body }),
  });
  const req = (/** @type {object} */ body, foreign = false) => /** @type {any} */ ({ body, foreign });
  return { api, calls, sent, req, res: /** @type {any} */ ({}) };
}

test("list reports each command's directory and the session running it", async () => {
  const live = session({ dir: root });
  const { api, sent, res } = makeApi({ sessions: [live] });
  await api.list(/** @type {any} */ ({}), res);
  const [{ body }] = /** @type {any[]} */ (sent);
  assert.deepEqual(
    body.servers.map((/** @type {any} */ s) => [s.id, s.dir, s.available, s.running]),
    [
      ["dev-queue", root, true, live.name],
      ["gone", root, false, null],
    ],
  );
});

test("list never asks tmux without shell access, and survives a tmux failure", async () => {
  const off = makeApi({ shellAccess: false, sessions: [session({ dir: root })] });
  await off.api.list(/** @type {any} */ ({}), off.res);
  assert.equal(off.calls.list, 0);
  assert.equal(/** @type {any} */ (off.sent[0]).body.servers[0].running, null);

  const broken = makeApi({ listFails: true });
  await broken.api.list(/** @type {any} */ ({}), broken.res);
  assert.equal(/** @type {any} */ (broken.sent[0]).status, 200);
  assert.equal(/** @type {any} */ (broken.sent[0]).body.servers.length, 2);
});

test("launch answers a running command with its session and starts nothing", async () => {
  const live = session({ dir: root });
  const { api, calls, sent, req, res } = makeApi({ sessions: [live] });
  await api.launch(req({ server: "dev-queue" }), res);
  assert.equal(calls.launch, 0);
  assert.deepEqual(sent, [{ status: 200, body: { name: live.name, label: live.label, running: true } }]);
});

test("a running command is shown even when its program is no longer on PATH", async () => {
  const live = session({ launcher: "gone", dir: root });
  const { api, calls, sent, req, res } = makeApi({ sessions: [live] });
  await api.launch(req({ server: "gone" }), res);
  assert.equal(calls.launch, 0);
  assert.equal(/** @type {any} */ (sent[0]).body.running, true);
});

test("a command not running is started once, and says so", async () => {
  const { api, calls, sent, req, res } = makeApi({ sessions: [session({ dir: join(root, "elsewhere") })] });
  await api.launch(req({ server: "dev-queue" }), res);
  assert.equal(calls.launch, 1, "a copy in another directory is not this command");
  assert.deepEqual(/** @type {any} */ (sent[0]).body, {
    name: "cockpit-new-1",
    label: `started in ${root}`,
    running: false,
  });
});

test("two concurrent starts of one command share one launch", async () => {
  const { api, calls, sent, req, res } = makeApi({ launchDelayMs: 30 });
  await Promise.all([api.launch(req({ server: "dev-queue" }), res), api.launch(req({ server: "dev-queue" }), res)]);
  assert.equal(calls.launch, 1);
  const bodies = sent.map((s) => /** @type {any} */ (s).body);
  assert.equal(bodies[0].name, bodies[1].name, "both get the same session");
  assert.deepEqual(
    bodies.map((b) => b.running).sort(),
    [false, true],
    "the second is told the command was already starting",
  );
  // Once settled, a later start goes back to asking tmux.
  await api.launch(req({ server: "dev-queue" }), res);
  assert.equal(calls.launch, 2);
});

test("launch and relaunch refuse a foreign origin before reading tmux", async () => {
  const { api, calls, req, res } = makeApi({ sessions: [session({ dir: root })] });
  await assert.rejects(
    api.launch(req({ server: "dev-queue" }, true), res),
    (err) => err instanceof RequestError && err.status === 403,
  );
  await assert.rejects(
    api.relaunch(req({ name: "cockpit-workspace-1bba" }, true), res),
    (err) => err instanceof RequestError && err.status === 403,
  );
  assert.equal(calls.list, 0);
});

test("relaunch refuses while another copy of the command is running, and respawns otherwise", async () => {
  const dead = session({ name: "cockpit-workspace-0a32", dir: root, exited: true });
  const busy = makeApi({ sessions: [dead, session({ dir: root })] });
  await assert.rejects(
    busy.api.relaunch(busy.req({ name: dead.name }), busy.res),
    (err) => err instanceof RequestError && err.status === 409 && /already running/.test(err.message),
  );
  assert.equal(busy.calls.relaunch, 0);

  const alone = makeApi({ sessions: [dead] });
  await alone.api.relaunch(alone.req({ name: dead.name }), alone.res);
  assert.equal(alone.calls.relaunch, 1);
  assert.deepEqual(alone.sent, [{ status: 200, body: { ok: true } }]);
});
