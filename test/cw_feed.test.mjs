import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { attentionOf, buildView, createFeed, detailLines, intOrNull, parseSnapshot, shortTag } from "../cw_feed.mjs";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (name) => JSON.parse(readFileSync(join(FIX, name), "utf8"));
// Fresh copy per test: several tests mutate a captured row on purpose.
const captured = () => ({
  tasks: load("dev_queue_tasks.json"),
  peek: load("queue_peek.json"),
  status: load("dev_queue_status.json"),
  sessions: load("session_list.json"),
});

const names = (tickets) => tickets.map((t) => `${t.client}/${t.ticketId}`).sort();

test("terminal tickets leave the board, and a live peek row does not resurrect them", () => {
  // Real capture: ticket 1001 (client-a) is completed in tasks yet still has a
  // RUNNING peek row, because cw was tearing the session down.
  const { tickets } = parseSnapshot(captured());
  assert.ok(!names(tickets).includes("client-a/1001"));
  // completed + cancelled are dropped; the 16 others stay.
  assert.equal(tickets.filter((t) => t.status === "completed" || t.status === "cancelled").length, 0);
  const fromTasks = tickets.filter((t) => !["1002", "1003"].includes(t.ticketId));
  assert.equal(fromTasks.length, 16);
});

test("peek rows with no task row are added as running tickets", () => {
  const { tickets } = parseSnapshot(captured());
  const peekOnly = tickets.filter((t) => ["1002", "1003"].includes(t.ticketId));
  assert.equal(peekOnly.length, 2);
  for (const t of peekOnly) {
    assert.equal(t.status, "running");
    assert.equal(t.recommend, "STOP");
    assert.equal(t.live, true);
    assert.equal(t.stage, null); // captured peek rows carry a null stage; stay null
    assert.equal(t.lane, null);
  }
});

test("without any task rows the board is built from peek alone (older cw)", () => {
  const { tickets } = parseSnapshot({ ...captured(), tasks: [] });
  assert.equal(tickets.length, 3);
});

test("tasks and peek join on (ticket, client), never on ticket id alone", () => {
  const input = captured();
  // Same ticket id under a second client, built by mutating a captured row's
  // client only. Peek still names client-a, so only client-a's copy is live.
  const base = input.tasks.find((r) => r.ticket_id === "1029");
  input.tasks.push({ ...base, client: "client-z" });
  input.peek.push({ ...input.peek[0], ticket: "1029", client: "client-a", recommend: "PEEK", session: "deadbeef" });
  const { tickets } = parseSnapshot(input);
  const a = tickets.find((t) => t.client === "client-a" && t.ticketId === "1029");
  const z = tickets.find((t) => t.client === "client-z" && t.ticketId === "1029");
  assert.equal(a.recommend, "PEEK");
  assert.equal(a.session, "deadbeef");
  assert.equal(z.recommend, "WAIT");
  assert.equal(z.live, false);
});

test("sessions bridge cw's session id to the daemon id that `claude agents` uses", () => {
  const { tickets } = parseSnapshot(captured());
  const t = (id) => tickets.find((x) => x.ticketId === id);
  // Running ticket 1029: its cw session id has a surface_ref in the capture.
  assert.equal(t("1029").session, "bb68718f");
  assert.equal(t("1029").surface, "52463ece");
  // 1016 is blocked_on_user; its cw session never got a daemon surface (null).
  assert.equal(t("1016").session, "8081bcd7");
  assert.equal(t("1016").surface, null);
  // Peek-only 1002's session is not in the session list at all: null, not a throw.
  assert.equal(t("1002").surface, null);
  // No session at all (pending): null.
  assert.equal(t("1019").session, null);
  assert.equal(t("1019").surface, null);
});

test("without the session list tickets still render, just unattachable", () => {
  const { tickets } = parseSnapshot({ ...captured(), sessions: [] });
  assert.ok(tickets.length > 0);
  assert.ok(tickets.every((x) => x.surface === null));
});

test("a task row's own stage wins; unknown stages read null, not an exception", () => {
  const input = captured();
  input.tasks[0].stage = "not-a-stage";
  input.tasks[1].stage = 7;
  assert.doesNotThrow(() => parseSnapshot(input));
});

test("parser ignores keys it does not know (live cw has grown fields)", () => {
  const input = captured();
  for (const r of input.tasks) Object.assign(r, { gate_block: { x: 1 }, brand_new_field: [1, 2] });
  for (const r of Object.values(input.status)) Object.assign(r, { effective: {}, paused_lanes: [], pending_skips: 0 });
  for (const r of input.peek) Object.assign(r, { pipeline_stage: "impl", stage_high_water: "review" });
  const { tickets } = parseSnapshot(input);
  const p = tickets.find((t) => t.ticketId === "1002");
  assert.equal(p.stage, "impl"); // pipeline_stage is preferred over the null scraped stage
  assert.equal(p.stageHighWater, "review");
});

test("intOrNull keeps absent distinct from zero and refuses booleans and NaN", () => {
  assert.equal(intOrNull(0), 0);
  assert.equal(intOrNull("3"), 3);
  assert.equal(intOrNull(true), null);
  assert.equal(intOrNull(Number.NaN), null);
  assert.equal(intOrNull(undefined), null);
  assert.equal(intOrNull("abc"), null);
  const { clients } = parseSnapshot(captured());
  assert.equal(clients[0].pending, null); // captured status rows never carry `pending`
});

test("captured clients: needs_attn alone makes a client NEEDS_YOU; no_pending is fine", () => {
  const { clients, tickets } = parseSnapshot(captured());
  const byName = Object.fromEntries(clients.map((c) => [c.name, c]));
  assert.equal(attentionOf(byName["client-l"], []), "needs_you");
  assert.equal(attentionOf(byName["client-f"], []), "fine");
  assert.equal(
    attentionOf(
      null,
      tickets.filter((t) => t.client === "client-a"),
    ),
    "needs_you",
  ); // STOP tickets
});

test("an unrecognised skip_reason reads BLOCKED, never fine", () => {
  const { clients } = parseSnapshot(captured());
  const c = { ...clients.find((x) => x.name === "client-f"), skipReason: "some_gate_cw_grew_later" };
  assert.equal(attentionOf(c, []), "blocked");
  assert.equal(shortTag(c), "some_gate_cw_g"); // raw text, cut to 14 chars
  assert.deepEqual(detailLines(c), ["skip: some_gate_cw_grew_later"]);
});

test("blocked_branch outranks needs_attn, and BLOCKED outranks ticket-driven NEEDS_YOU", () => {
  const { clients, tickets } = parseSnapshot(captured());
  const c = { ...clients.find((x) => x.name === "client-l"), blockedBranch: "main" };
  assert.equal(attentionOf(c, []), "blocked");
  assert.equal(
    attentionOf(
      c,
      tickets.filter((t) => t.recommend === "STOP"),
    ),
    "blocked",
  );
  assert.equal(shortTag(c), "BLOCKED");
});

test("a blocked client with no tickets still gets a row (tracks come from clients)", () => {
  const input = captured();
  input.status["client-f"].skip_reason = "freshness_gate";
  input.status["client-f"].freshness_detail = "main is 3 commits behind";
  const view = buildView(parseSnapshot(input));
  const row = view.find((r) => r.name === "client-f");
  assert.ok(row, "client-f has no tickets but is gated, so it must be on the board");
  assert.equal(row.attention, "blocked");
  assert.equal(row.tag, "freshness_gate");
  assert.deepEqual(row.detail, ["skip: freshness_gate", "why: main is 3 commits behind"]);
});

test("roster: clients with tickets plus notable ones; fine and idle clients stay off", () => {
  const view = buildView(parseSnapshot(captured()));
  const shown = view.map((r) => r.name);
  assert.ok(shown.includes("client-l")); // needs_attn, no tickets
  assert.ok(!shown.includes("client-f")); // fine, no tickets
  for (const c of ["client-a", "client-b", "client-c", "client-d", "client-e"]) assert.ok(shown.includes(c));
});

test("feed suggestions include every status client, including fine clients hidden from the rail", async () => {
  const feed = createFeed({ run: fakeRun().run, now: () => 1_000_000 });
  const snap = await feed.get({ wait: true });
  assert.ok(!snap.clients.some((client) => client.name === "client-f"));
  assert.ok(snap.clientNames.includes("client-f"));
  assert.deepEqual(
    snap.clientNames,
    [...snap.clientNames].sort((a, b) => a.localeCompare(b)),
  );
  assert.equal(snap.sources.status.ok, true);
  assert.equal(snap.clientNamesStale, false);
});

test("view order is attention-first, then name, and deterministic", () => {
  const input = captured();
  input.status["client-f"].skip_reason = "freshness_gate";
  const first = buildView(parseSnapshot(input)).map((r) => r.name);
  const second = buildView(parseSnapshot(input)).map((r) => r.name);
  assert.deepEqual(first, second);
  assert.equal(first[0], "client-f"); // the only BLOCKED client leads
});

test("lane_cap_blocked is BLOCKED state but flagged so the UI can render it amber", () => {
  const input = captured();
  input.status["client-f"].skip_reason = "lane_cap_blocked";
  const row = buildView(parseSnapshot(input)).find((r) => r.name === "client-f");
  assert.equal(row.attention, "blocked");
  assert.equal(row.laneCap, true);
});

// ---- feed (cache, in-flight guard, per-source degrade) ----

function fakeRun(overrides = {}) {
  const calls = [];
  const data = captured();
  const run = async (args) => {
    calls.push(args.join(" "));
    const name =
      args[0] === "queue" ? "peek" : args[0] === "session" ? "sessions" : args[1] === "tasks" ? "tasks" : "status";
    if (overrides[name]) return overrides[name](args);
    return data[name];
  };
  return { run, calls };
}

test("feed: concurrent viewers cost one process per source per interval", async () => {
  // Four sources: tasks, peek, status, sessions.
  const { run, calls } = fakeRun();
  let t = 1_000_000;
  const feed = createFeed({ run, now: () => t, intervalMs: 20_000 });
  await Promise.all(Array.from({ length: 10 }, () => feed.get()));
  await feed.get({ wait: true });
  assert.equal(calls.length, 4);
  t += 5_000; // a viewer polls again inside the interval
  await feed.get({ wait: true });
  assert.equal(calls.length, 4);
  t += 20_000; // interval elapsed
  await feed.get({ wait: true });
  assert.equal(calls.length, 8);
});

test("feed: first read returns not-ready immediately instead of blocking on cw", async () => {
  const { run } = fakeRun({ tasks: () => new Promise(() => {}), peek: () => new Promise(() => {}) });
  const feed = createFeed({ run });
  const snap = await feed.get();
  assert.equal(snap.ready, false);
  assert.equal(snap.stale, true);
});

test("feed: losing status keeps the ticket board; losing tasks keeps peek-only tickets", async () => {
  const statusDown = createFeed({ run: fakeRun({ status: () => Promise.reject(new Error("boom")) }).run });
  const a = await statusDown.get({ wait: true });
  assert.equal(a.ready, true);
  assert.equal(a.sources.status.ok, false);
  assert.match(a.sources.status.error, /boom/);
  assert.equal(a.clientNamesStale, true);
  assert.ok(a.clients.some((r) => r.tickets.length > 0));

  const tasksDown = createFeed({ run: fakeRun({ tasks: () => Promise.reject(new Error("nope")) }).run });
  const b = await tasksDown.get({ wait: true });
  assert.equal(b.ready, true);
  assert.deepEqual(
    b.clients
      .flatMap((r) => r.tickets)
      .map((t) => t.ticketId)
      .sort(),
    ["1001", "1002", "1003"],
  );
});

test("feed: both ticket sources down is an outage, never an empty 'quiet' board", async () => {
  const feed = createFeed({
    run: fakeRun({ tasks: () => Promise.reject(new Error("a")), peek: () => Promise.reject(new Error("b")) }).run,
  });
  const snap = await feed.get({ wait: true });
  assert.equal(snap.ready, false);
  assert.equal(snap.stale, true);
});

test("feed: a failed refresh keeps the last good data and flags the source", async () => {
  let fail = false;
  const base = fakeRun();
  const run = async (args) => {
    if (fail) throw new Error("cw timed out");
    return base.run(args);
  };
  let t = 0;
  const feed = createFeed({ run, now: () => t, intervalMs: 1_000 });
  const good = await feed.get({ wait: true });
  fail = true;
  t += 1_500;
  const after = await feed.get({ wait: true });
  assert.equal(after.ready, true);
  assert.equal(after.sources.tasks.ok, false);
  assert.equal(after.clients.length, good.clients.length);
  t += 10_000; // > 3 intervals since the last good read
  assert.equal((await feed.get({ wait: true })).stale, true);
});

test("feed: a wrong-shaped payload is a source failure, not a crash", async () => {
  const feed = createFeed({ run: fakeRun({ tasks: () => ({ not: "an array" }) }).run });
  const snap = await feed.get({ wait: true });
  assert.equal(snap.sources.tasks.ok, false);
  assert.match(snap.sources.tasks.error, /unexpected payload shape/);
});

// ---- live check against the real cw on this machine (opt-in) ----

test("live: parser accepts current cw output", { skip: process.env.COCKPIT_LIVE !== "1" }, () => {
  const cw = (...args) => JSON.parse(execFileSync("cw", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  const snap = parseSnapshot({
    tasks: cw("dev-queue", "tasks", "--json"),
    peek: cw("queue", "peek", "--json"),
    status: cw("dev-queue", "status", "--json"),
    sessions: cw("session", "list", "--json"),
  });
  assert.ok(snap.clients.length > 0);
  for (const t of snap.tickets) {
    assert.ok(typeof t.ticketId === "string" && t.ticketId.length > 0);
    assert.ok(!["completed", "failed", "cancelled"].includes(t.status));
  }
  buildView(snap); // must not throw
});
