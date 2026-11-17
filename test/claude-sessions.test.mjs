import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { readClaudeSessions } from "../claude-sessions.mjs";

const FIXTURES = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const interactive = JSON.parse(readFileSync(join(FIXTURES, "claude_session_file.json"), "utf8"));
const background = JSON.parse(readFileSync(join(FIXTURES, "claude_session_file_background.json"), "utf8"));
const NAME = "cockpit-proj-0001"; // the session the captured file names
const CREATED = interactive.startedAt - 60_000; // the tmux session was made a minute before Claude started

const tmp = mkdtempSync(join(tmpdir(), "claude-sessions-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let serial = 0;
/** A fresh session-file directory holding these files (name -> content). @param {Record<string, unknown>} files */
function sessionsDir(files) {
  const dir = join(tmp, `d${++serial}`);
  mkdirSync(dir);
  for (const [name, content] of Object.entries(files))
    writeFileSync(join(dir, name), typeof content === "string" ? content : JSON.stringify(content));
  return dir;
}
const alive = () => true;
const live = new Map([[NAME, CREATED]]);

test("maps a cockpit tmux session to the live conversation in it (captured file)", async () => {
  const { links: found } = await readClaudeSessions(live, {
    dir: sessionsDir({ "4242.json": interactive }),
    isAlive: alive,
  });
  assert.deepEqual([...found], [[NAME, { sessionId: interactive.sessionId, cwd: interactive.cwd }]]);
});

test("ignores background sessions, dead pids, other tmux, sessions not running, junk and unreadable files", async () => {
  const dir = sessionsDir({
    "1.json": background, // no tmux key at all
    "2.json": { ...interactive, pid: 2 }, // dead below
    "3.json": { ...interactive, pid: 3, tmux: "work:@1.%1" }, // the operator's own tmux, not ours
    "4.json": { ...interactive, pid: 4, sessionId: "not-a-uuid" },
    "5.json": { ...interactive, pid: 5, tmux: "cockpit-other-0002:@1.%1" }, // not a live cockpit session
    "6.json": "{ being written",
    "7.json.tmp": interactive,
    "notes.txt": "hello",
  });
  const { links: found } = await readClaudeSessions(live, { dir, isAlive: (pid) => pid !== 2 });
  assert.deepEqual([...found], []);
  assert.deepEqual([...(await readClaudeSessions(live, { dir: join(tmp, "missing"), isAlive: alive })).links], []);
});

test("a file from before the tmux session was created is stale (a reboot, a reused pid)", async () => {
  const dir = sessionsDir({ "4242.json": interactive });
  const recreated = new Map([[NAME, interactive.startedAt + 60_000]]);
  assert.deepEqual([...(await readClaudeSessions(recreated, { dir, isAlive: alive })).links], []);
});

test("keeps the newest of two live conversations in one tmux session", async () => {
  const older = { ...interactive, pid: 10, sessionId: "00000000-0000-4000-8000-00000000000a" };
  const newer = {
    ...interactive,
    pid: 11,
    sessionId: "00000000-0000-4000-8000-00000000000b",
    startedAt: interactive.startedAt + 1,
  };
  const { links: found } = await readClaudeSessions(live, {
    dir: sessionsDir({ "11.json": newer, "10.json": older }),
    isAlive: alive,
  });
  assert.equal(found.get(NAME)?.sessionId, newer.sessionId);
});

test("reads nothing when no cockpit terminal is running", async () => {
  const { links: found } = await readClaudeSessions(new Map(), {
    dir: sessionsDir({ "4242.json": interactive }),
    isAlive: alive,
  });
  assert.equal(found.size, 0);
});

test("a file started within tmux's one-second rounding of the session counts; older ones do not", async () => {
  const dir = sessionsDir({ "4242.json": interactive });
  const read = async (/** @type {number | null} */ created) =>
    (await readClaudeSessions(new Map([[NAME, created]]), { dir, isAlive: alive })).links.size;
  assert.equal(await read(interactive.startedAt + 1500), 1, "1.5 s before created: same session");
  assert.equal(await read(interactive.startedAt + 3000), 0, "3 s before created: an earlier session");
  assert.equal(await read(null), 1, "no created time: not judged stale");
});

test("trusted only when the read found a live conversation: proof it still works here", (t) => {
  const trusted = async (/** @type {string} */ dir, isAlive = alive) =>
    (await readClaudeSessions(live, { dir, isAlive })).trusted;
  return (async () => {
    assert.equal(await trusted(sessionsDir({ "4242.json": interactive })), true);
    assert.equal(await trusted(sessionsDir({ "1.json": background })), false, "files, none for our terminals");
    assert.equal(await trusted(sessionsDir({})), false, "no Claude running anywhere");
    assert.equal(await trusted(join(tmp, "missing")), false, "no directory (or a moved one)");
    assert.equal(await trusted(sessionsDir({ "1.json": { pid: 1, id: "renamed-field" } })), false, "a format change");
    assert.equal(await trusted(sessionsDir({ "4242.json": interactive }), () => false), false, "pids not visible here");
    if (process.getuid?.() === 0) {
      t.skip("root reads any directory");
      return;
    }
    const unreadable = sessionsDir({ "4242.json": interactive });
    chmodSync(unreadable, 0o000);
    try {
      assert.equal(await trusted(unreadable), false, "a directory that cannot be read");
    } finally {
      chmodSync(unreadable, 0o700);
    }
  })();
});
