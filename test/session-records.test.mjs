import assert from "node:assert/strict";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { createSessionRecords, recordsFor } from "../session-records.mjs";

const tmp = mkdtempSync(join(tmpdir(), "session-records-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
let serial = 0;
const freshFile = () => join(tmp, `s${++serial}`, "records.json");
const read = (/** @type {string} */ file) => JSON.parse(readFileSync(file, "utf8"));
const DAY = 24 * 60 * 60 * 1000;
const LINK = { sessionId: "00000000-0000-4000-8000-000000000001", cwd: "/w/proj/.claude/worktrees/wt" };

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
/** @type {Map<string, { sessionId: string, cwd: string }>} */
const none = new Map();
const linked = (name = "cockpit-proj-0001") => new Map([[name, LINK]]);

/** A store whose clock the test moves. */
function clocked(file = freshFile()) {
  const clock = { now: 1_000_000 };
  /** @type {string[]} */
  const logs = [];
  return { clock, logs, file, records: createSessionRecords({ file, now: () => clock.now, log: (m) => logs.push(m) }) };
}

test("records each live terminal and its conversation, privately, and lists them once ended", async () => {
  const { records, file } = clocked();
  await records.observe(
    [term(), term({ name: "cockpit-proj-0002", label: "Terminal · proj", launcher: "terminal" })],
    linked(),
  );
  assert.equal(statSync(file).mode & 0o777, 0o600, "the file is private");
  assert.equal(statSync(dirname(file)).mode & 0o777, 0o700, "and so is its directory");
  // A new server process after a reboot: an empty tmux.
  const later = createSessionRecords({ file });
  assert.deepEqual(await later.ended(new Set()), [
    { name: "cockpit-proj-0001", dir: "/w/proj", label: "Claude · proj", claude: true },
    { name: "cockpit-proj-0002", dir: "/w/proj", label: "Terminal · proj", claude: false },
  ]);
  assert.deepEqual((await later.get("cockpit-proj-0001"))?.claude, LINK);
  assert.deepEqual(
    (await later.ended(new Set(["cockpit-proj-0001"]))).map((e) => e.name),
    ["cockpit-proj-0002"],
  );
});

test("a conversation seen after the terminal was recorded is written at once", async () => {
  const { records, file } = clocked();
  await records.observe([term()], none);
  assert.equal(read(file).sessions["cockpit-proj-0001"].claude, null);
  await records.observe([term()], linked());
  assert.deepEqual(read(file).sessions["cockpit-proj-0001"].claude, LINK);
});

test("a conversation survives a shutdown's gap but not a Claude quit minutes ago", async () => {
  const { records, clock, file } = clocked();
  await records.observe([term()], linked());
  clock.now += 3 * 60 * 1000;
  await records.observe([term()], linked()); // still running: its time is kept fresh on disk
  clock.now += 30 * 1000; // a shutdown: Claude has exited, tmux has not yet
  await records.observe([term()], none);
  assert.deepEqual(read(file).sessions["cockpit-proj-0001"].claude, LINK, "kept through the gap");
  clock.now += 10 * 60 * 1000; // the shell is in use long after Claude quit
  await records.observe([term()], none);
  assert.equal(read(file).sessions["cockpit-proj-0001"].claude, null, "the shell comes back, not the old conversation");
});

test("nothing is written while nothing changed, and `seen` is refreshed hourly", async () => {
  const { records, clock, file } = clocked();
  await records.observe([term()], none);
  const first = readFileSync(file, "utf8");
  clock.now += 10 * 60 * 1000;
  await records.observe([term()], none);
  assert.equal(readFileSync(file, "utf8"), first, "an unchanged pass writes nothing");
  clock.now += 2 * 60 * 60 * 1000;
  await records.observe([term()], none);
  assert.equal(read(file).sessions["cockpit-proj-0001"].seen, clock.now, "seen refreshed");
  assert.equal(statSync(file).mode & 0o777, 0o600, "still private after a rewrite");
});

test("a resume keeps the directory the terminal was first launched in", async () => {
  const { records, file } = clocked();
  await records.observe([term()], none);
  await records.observe([term({ dir: LINK.cwd })], none); // resumed in the conversation's worktree
  assert.equal(read(file).sessions["cockpit-proj-0001"].dir, "/w/proj");
});

test("servers and exited panes are not recorded", async () => {
  const { records } = clocked();
  await records.observe(
    [term(), term({ name: "cockpit-srv-0003", purpose: "server" }), term({ name: "cockpit-proj-0004", exited: true })],
    none,
  );
  assert.deepEqual(
    (await records.ended(new Set())).map((e) => e.name),
    ["cockpit-proj-0001"],
  );
});

test("age counts from the last time a cockpit was alive, not the wall clock", async () => {
  const { records, clock } = clocked();
  await records.observe([term()], none);
  clock.now += 40 * DAY; // the machine was off for forty days
  await records.observe([], none); // the first pass after boot
  assert.deepEqual(
    (await records.ended(new Set())).map((e) => e.name),
    ["cockpit-proj-0001"],
  );
  // A record the cockpit has not seen for a month while it was running is dropped.
  await records.observe([term({ name: "cockpit-proj-0002" })], none);
  clock.now += 31 * DAY;
  await records.observe([term({ name: "cockpit-proj-0002" })], none);
  assert.deepEqual(
    (await records.ended(new Set())).map((e) => e.name),
    ["cockpit-proj-0002"],
  );
});

test("a forgotten terminal stays forgotten, even against a pass already in flight", async () => {
  const { records } = clocked();
  await records.observe([term()], none);
  const inFlight = [term()]; // a listing taken before the kill
  await records.forget("cockpit-proj-0001");
  await records.observe(inFlight, none);
  assert.deepEqual(await records.ended(new Set()), []);
  assert.equal(await records.get("cockpit-proj-0001"), null);
});

test("two servers sharing the file keep each other's records and forgets", async () => {
  const file = freshFile();
  const a = createSessionRecords({ file });
  const b = createSessionRecords({ file });
  await a.observe([term({ name: "cockpit-a-0001" })], none);
  await b.observe([term({ name: "cockpit-b-0001" })], none);
  await Promise.all([
    a.observe([term({ name: "cockpit-a-0002" })], none),
    b.observe([term({ name: "cockpit-b-0002" })], none),
  ]);
  assert.deepEqual((await a.ended(new Set())).map((e) => e.name).sort(), [
    "cockpit-a-0001",
    "cockpit-a-0002",
    "cockpit-b-0001",
    "cockpit-b-0002",
  ]);
  await a.forget("cockpit-b-0001");
  await b.observe([term({ name: "cockpit-b-0002" })], none);
  assert.equal(await b.get("cockpit-b-0001"), null, "b does not write back what a forgot");
});

test("a corrupt file is moved aside, never overwritten; a newer version's file is left alone", async () => {
  const { records, file, logs } = clocked();
  await records.observe([term()], none);
  writeFileSync(file, "{ half written");
  await records.observe([term({ name: "cockpit-proj-0002" })], none);
  const aside = readdirSync(dirname(file)).filter((f) => f.startsWith("records.json.corrupt-"));
  assert.equal(aside.length, 1, "the unreadable file is kept");
  assert.equal(readFileSync(join(dirname(file), aside[0] ?? ""), "utf8"), "{ half written");
  assert.match(logs.join("\n"), /moved to/);

  writeFileSync(file, JSON.stringify({ v: 2, sessions: { "cockpit-proj-0009": { future: true } } }));
  await assert.rejects(records.observe([term()], none), /another cockpit version/);
  assert.equal(read(file).v, 2, "not rewritten");
  await assert.rejects(records.ended(new Set()), /another cockpit version/);
});

test("a stale lock file (its holder died) is broken; nothing is left locked", async () => {
  const { records, file } = clocked();
  await records.observe([term()], none);
  writeFileSync(`${file}.lock`, "");
  const old = new Date(Date.now() - 60_000);
  utimesSync(`${file}.lock`, old, old);
  await records.observe([term({ name: "cockpit-proj-0002" })], none);
  assert.equal(existsSync(`${file}.lock`), false);
  assert.equal((await records.ended(new Set())).length, 2);
});

test("a store with no file keeps nothing", async () => {
  const records = createSessionRecords({ file: null });
  await records.observe([term()], linked());
  await records.forget("cockpit-proj-0001");
  assert.deepEqual(await records.ended(new Set()), []);
  assert.equal(await records.get("cockpit-proj-0001"), null);
});

test("recordsFor: the operator's own files belong to the operator's tmux socket only", () => {
  const own = recordsFor({}, "cw-cockpit", "cw-cockpit");
  assert.match(own.claudeSessions ?? "", /\.claude\/sessions$/);
  const testSocket = recordsFor({}, "cw-cockpit-e2e-1", "cw-cockpit");
  assert.equal(testSocket.claudeSessions, null, "a test socket reads no Claude files");
  const explicit = recordsFor(
    { COCKPIT_SESSION_RECORDS: join(tmp, "x.json"), COCKPIT_CLAUDE_SESSIONS: join(tmp, "c") },
    "cw-cockpit-e2e-1",
    "cw-cockpit",
  );
  assert.equal(explicit.claudeSessions, join(tmp, "c"));
});
