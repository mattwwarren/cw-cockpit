import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
const worktree = join(proj, ".claude", "worktrees", "wt");
mkdirSync(worktree, { recursive: true });
const configPath = join(root, "config.json");
writeFileSync(
  configPath,
  JSON.stringify({
    root,
    default: "claude",
    launchers: [
      { id: "claude", label: "Claude", command: ["sh", "-w"] }, // replaced per test below
      { id: "terminal", label: "Terminal", command: null },
      { id: "ask", label: "Ask", command: ["sh", "{{client}}"] },
    ],
  }),
);
const SESSION = "00000000-0000-4000-8000-000000000001";

/** @param {{ claude?: { sessionId: string, cwd: string } | null, launcher?: string, dir?: string, live?: boolean, claudeCommand?: string[] }} [opts] */
async function setup({
  claude = { sessionId: SESSION, cwd: worktree },
  launcher = "claude",
  dir = proj,
  live = false,
  claudeCommand,
} = {}) {
  if (claudeCommand) {
    writeFileSync(
      configPath,
      JSON.stringify({
        root,
        default: "claude",
        launchers: [
          { id: "claude", label: "Claude", command: claudeCommand },
          { id: "terminal", label: "Terminal", command: null },
          { id: "ask", label: "Ask", command: ["sh", "{{client}}"] },
        ],
      }),
    );
  }
  const name = "cockpit-proj-0001";
  const session = { name, purpose: "terminal", dir, label: "Claude · proj", launcher, exited: false };
  const claudeMap = new Map(claude ? [[name, { ...claude, startedAt: 1 }]] : []);
  const records = createSessionRecords({
    file: join(root, `records-${Math.random()}.json`),
    readClaude: async () => claudeMap,
  });
  await records.observe([session]);
  /** @type {any[]} */
  const launches = [];
  const tmux = {
    list: async () => (live ? [session] : []),
    launch: async (/** @type {any} */ target) => {
      launches.push(target);
      return { name: target.name, label: target.label };
    },
    kill: async () => {},
  };
  /** @type {{ status: number, body: any }[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath,
    tmux,
    records,
    shellAccess: true,
    readJson: async (/** @type {any} */ req) => req.body,
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: (_res, status, body) => sent.push({ status, body }),
  });
  const resume = () => api.resume(/** @type {any} */ ({ body: { name } }), /** @type {any} */ ({}));
  return { api, records, launches, sent, resume, name };
}

test("resuming a Claude terminal restarts its launcher under the same name, in the conversation's worktree", async () => {
  const { launches, sent, resume, name } = await setup({
    claudeCommand: ["claude", "-w", "--permission-mode", "auto"],
  });
  await resume();
  assert.equal(launches.length, 1);
  assert.equal(launches[0].name, name, "the saved layout still points at it");
  assert.equal(launches[0].label, "Claude · proj");
  assert.equal(launches[0].cwd, worktree);
  assert.deepEqual(launches[0].launcher.command, ["claude", "--permission-mode", "auto", "--resume", SESSION]);
  assert.deepEqual(sent, [{ status: 200, body: { name, label: "Claude · proj", resumed: true, conversation: true } }]);
});

test("a worktree that is gone falls back to the terminal's own directory", async () => {
  const { launches, resume } = await setup({
    claude: { sessionId: SESSION, cwd: join(proj, ".claude", "worktrees", "removed") },
    claudeCommand: ["claude"],
  });
  await resume();
  assert.equal(launches[0].cwd, proj);
});

test("a conversation directory outside the workspace root is never used", async () => {
  const { launches, resume } = await setup({
    claude: { sessionId: SESSION, cwd: tmpdir() },
    claudeCommand: ["claude"],
  });
  await resume();
  assert.equal(launches[0].cwd, proj);
});

test("a terminal that is still running is not started again", async () => {
  const { launches, sent, resume } = await setup({ live: true, claudeCommand: ["claude"] });
  await resume();
  assert.equal(launches.length, 0);
  assert.equal(sent[0]?.body.resumed, false);
});

test("a plain terminal starts its launcher again; one where Claude ran by hand resumes it", async () => {
  const plain = await setup({ launcher: "terminal", claude: null });
  await plain.resume();
  assert.equal(plain.launches[0].launcher.command, null, "a login shell");
  const byHand = await setup({ launcher: "terminal" });
  await byHand.resume();
  assert.deepEqual(byHand.launches[0].launcher.command, ["claude", "--resume", SESSION]);
});

test("resume refuses unknown, unrecorded, templated and unconfigured terminals", async () => {
  const { api } = await setup({ claudeCommand: ["claude"] });
  const res = /** @type {any} */ ({});
  const rejects = (/** @type {object} */ body, /** @type {RegExp} */ message) =>
    assert.rejects(
      api.resume(/** @type {any} */ ({ body }), res),
      (err) => err instanceof RequestError && message.test(err.message),
    );
  await rejects({ name: "../etc" }, /bad session name/);
  await rejects({ name: "cockpit-never-seen" }, /nothing was recorded/);
  const templated = await setup({ launcher: "ask" });
  await assert.rejects(templated.resume(), /asks for values/);
  const gone = await setup({ launcher: "removed-launcher" });
  await assert.rejects(gone.resume(), /no longer configured/);
});

test("closing a terminal on purpose forgets it, so it is not offered after a reboot", async () => {
  const { api, records, name } = await setup({ claudeCommand: ["claude"] });
  assert.equal((await records.ended(new Set())).length, 1);
  await api.kill(/** @type {any} */ ({ body: { name } }), /** @type {any} */ ({}));
  assert.deepEqual(await records.ended(new Set()), []);
});

test("the listing carries the terminals that ended and can be resumed", async () => {
  const { api, sent, name } = await setup({ claudeCommand: ["claude"] });
  await api.list(/** @type {any} */ ({}), /** @type {any} */ ({}));
  assert.deepEqual(sent.at(-1)?.body, {
    terminals: [],
    ended: [{ name, dir: proj, label: "Claude · proj", claude: true }],
  });
});
