import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createSessionRecords, readClaudeSessions, resumeArgv } from "../session-records.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const interactive = JSON.parse(readFileSync(join(FIXTURES, "claude_session_file.json"), "utf8"));
const background = JSON.parse(readFileSync(join(FIXTURES, "claude_session_file_background.json"), "utf8"));

const tmp = mkdtempSync(join(tmpdir(), "session-records-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let dirSerial = 0;
/** A fresh Claude sessions directory holding these files (name -> content). @param {Record<string, unknown>} files */
function sessionsDir(files) {
  const dir = join(tmp, `claude-${++dirSerial}`);
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
}
const alive = () => true;

test("readClaudeSessions maps a cockpit tmux session to the live conversation in it (captured file)", async () => {
  const found = await readClaudeSessions(sessionsDir({ "4242.json": interactive }), alive);
  assert.deepEqual(
    [...found],
    [
      [
        "cockpit-proj-0001",
        { sessionId: interactive.sessionId, cwd: interactive.cwd, startedAt: interactive.startedAt },
      ],
    ],
  );
});

test("readClaudeSessions ignores background sessions, dead pids, other tmux, junk and unreadable files", async () => {
  const dir = sessionsDir({
    "1.json": background, // no tmux key at all
    "2.json": { ...interactive, pid: 2 }, // dead below
    "3.json": { ...interactive, pid: 3, tmux: "work:@1.%1" }, // the operator's own tmux, not ours
    "4.json": { ...interactive, pid: 4, sessionId: "not-a-uuid" },
    "5.json": "{ being written",
    "6.json.tmp": interactive,
    "notes.txt": "hello",
  });
  const found = await readClaudeSessions(dir, (pid) => pid !== 2);
  assert.deepEqual([...found.keys()], []);
  assert.deepEqual([...(await readClaudeSessions(join(tmp, "missing"), alive))], []);
});

test("readClaudeSessions keeps the newest of two live conversations in one tmux session", async () => {
  const older = { ...interactive, pid: 10, sessionId: "00000000-0000-4000-8000-00000000000a", startedAt: 1 };
  const newer = { ...interactive, pid: 11, sessionId: "00000000-0000-4000-8000-00000000000b", startedAt: 2 };
  const found = await readClaudeSessions(sessionsDir({ "11.json": newer, "10.json": older }), alive);
  assert.equal(found.get("cockpit-proj-0001")?.sessionId, newer.sessionId);
});

/** @param {Partial<{ name: string, purpose: string, dir: string, label: string, launcher: string, exited: boolean }>} over */
const term = (over = {}) => ({
  name: "cockpit-proj-0001",
  purpose: "terminal",
  dir: "/w/proj",
  label: "Claude · proj",
  launcher: "claude",
  exited: false,
  ...over,
});

test("records keep each live terminal and its conversation, survive a restart, and list the ended ones", async () => {
  const file = join(tmp, "state", "records.json");
  let claude = new Map([
    ["cockpit-proj-0001", { sessionId: interactive.sessionId, cwd: interactive.cwd, startedAt: 1 }],
  ]);
  const records = createSessionRecords({ file, readClaude: async () => claude, now: () => 1000 });
  await records.observe([term(), term({ name: "cockpit-proj-0002", label: "Terminal · proj", launcher: "terminal" })]);
  assert.equal(statSync(file).mode & 0o777, 0o600, "the record file is private");

  // The conversation exits (Claude removes its file): the record keeps the last one seen.
  claude = new Map();
  await records.observe([term()]);

  // A reboot: a new server process, an empty tmux.
  const after = createSessionRecords({ file, readClaude: async () => new Map(), now: () => 2000 });
  assert.deepEqual(await after.ended(new Set()), [
    { name: "cockpit-proj-0001", dir: "/w/proj", label: "Claude · proj", claude: true },
    { name: "cockpit-proj-0002", dir: "/w/proj", label: "Terminal · proj", claude: false },
  ]);
  assert.deepEqual((await after.get("cockpit-proj-0001"))?.claude, {
    sessionId: interactive.sessionId,
    cwd: interactive.cwd,
  });
  assert.deepEqual(await after.ended(new Set(["cockpit-proj-0001"])), [
    { name: "cockpit-proj-0002", dir: "/w/proj", label: "Terminal · proj", claude: false },
  ]);
});

test("records skip servers and exited panes, forget on request, and drop the month-old", async () => {
  const file = join(tmp, "records-2.json");
  let now = 0;
  const records = createSessionRecords({ file, readClaude: async () => new Map(), now: () => now });
  await records.observe([
    term(),
    term({ name: "cockpit-srv-0003", purpose: "server" }),
    term({ name: "cockpit-proj-0004", exited: true }),
  ]);
  assert.deepEqual(
    (await records.ended(new Set())).map((e) => e.name),
    ["cockpit-proj-0001"],
  );
  await records.forget("cockpit-proj-0001");
  assert.deepEqual(await records.ended(new Set()), []);

  await records.observe([term({ name: "cockpit-proj-0005" })]);
  now = 31 * 24 * 60 * 60 * 1000;
  await records.observe([]);
  assert.deepEqual(await records.ended(new Set()), [], "a record unseen for a month is dropped");
});

test("records start empty from a missing or corrupt file instead of failing", async () => {
  const corrupt = join(tmp, "corrupt.json");
  writeFileSync(corrupt, "{ nope");
  for (const file of [join(tmp, "absent.json"), corrupt]) {
    const records = createSessionRecords({ file, readClaude: async () => new Map() });
    assert.deepEqual(await records.ended(new Set()), []);
  }
});

const link = { sessionId: "00000000-0000-4000-8000-000000000001", cwd: "/w/proj" };

test("resumeArgv resumes the conversation and drops worktree and conversation-picking flags", () => {
  assert.deepEqual(resumeArgv(["claude"], link), ["claude", "--resume", link.sessionId]);
  assert.deepEqual(resumeArgv(["claude", "-w", "--permission-mode", "auto"], link), [
    "claude",
    "--permission-mode",
    "auto",
    "--resume",
    link.sessionId,
  ]);
  assert.deepEqual(resumeArgv(["claude", "--worktree", "named", "--model", "opus"], link), [
    "claude",
    "--model",
    "opus",
    "--resume",
    link.sessionId,
  ]);
  assert.deepEqual(resumeArgv(["claude", "--worktree=x", "-c", "--session-id", "abc", "-r"], link), [
    "claude",
    "--resume",
    link.sessionId,
  ]);
});

test("resumeArgv starts a terminal with no recorded conversation exactly as configured", () => {
  assert.deepEqual(resumeArgv(["claude", "-w"], null), ["claude", "-w"]);
  assert.equal(resumeArgv(null, null), null);
});

test("resumeArgv resumes Claude started by hand in a shell, and never adds --resume to another program", () => {
  assert.deepEqual(resumeArgv(null, link), ["claude", "--resume", link.sessionId]);
  assert.deepEqual(resumeArgv(["/usr/local/bin/claude", "-w"], link), [
    "/usr/local/bin/claude",
    "--resume",
    link.sessionId,
  ]);
  assert.deepEqual(
    resumeArgv(["codex", "-w", "-c"], link),
    ["codex", "-w", "-c"],
    "a Claude run inside codex is codex's",
  );
});
