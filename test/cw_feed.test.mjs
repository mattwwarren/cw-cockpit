import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createBoardArtLive, liveIdentity } from "../board-art-live.mjs";
import { createFeed } from "../cw_feed.mjs";
import { captured, fakeRun, makeAttemptGates } from "./cw-captures.mjs";
import { makeLinkCandidates } from "./cw-link-fixtures.mjs";

test("live art keeps backoff and checks accepted mints after healthy feed refreshes", async () => {
  const data = captured();
  const gates = makeAttemptGates();
  let feedNow = 0;
  let liveNow = 0;
  const { run } = fakeRun({ peek: gates.overrides.peek });
  const feed = createFeed({ run, now: () => feedNow });
  gates.arm("peek").resolve(data.peek);
  const { board } = await feed.get({ wait: true });
  const [busy, accepted] = board.clients
    .flatMap(({ tickets }) => tickets)
    .map(({ client, ticketId }) => liveIdentity(client, ticketId).alias);
  assert.ok(busy && accepted);
  const calls = [];
  const live = createBoardArtLive({
    feed,
    now: () => liveNow,
    identify(client, ticketId) {
      const identity = liveIdentity(client, ticketId);
      return identity?.alias === busy || identity?.alias === accepted ? identity : null;
    },
    cache: {
      lookup: async () => "miss",
      read: async () => null,
      publish: async () => false,
    },
    profiles: async () => ["a"],
    transport: {
      async mint(alias, _profile, options) {
        assert.ok(options.current());
        calls.push([alias, "mint"]);
        return alias === busy ? 503 : 202;
      },
      async familyStatus(alias) {
        calls.push([alias, "status"]);
        return { state: "queued", reason: null };
      },
      async familyAsset() {
        throw new Error("unexpected asset request");
      },
    },
  });
  async function beat(at) {
    liveNow = at;
    assert.deepEqual(live.demand("pane", true), []);
    await settle();
  }
  async function refresh(at) {
    feedNow += 20_000;
    const peek = gates.arm("peek");
    const pending = feed.refreshDue();
    await pending.tasks;
    const sent = calls.length;
    await beat(at);
    assert.equal(calls.length, sent);
    peek.resolve(data.peek);
    await Promise.all(Object.values(pending));
  }
  const steps = (alias) => calls.filter(([id]) => id === alias).map(([, step]) => step);
  await beat(0);
  await refresh(5_000);
  await beat(14_999);
  assert.deepEqual(steps(busy), ["mint"]);
  assert.deepEqual(steps(accepted), ["mint", "status"]);
  await beat(15_000);
  assert.deepEqual(steps(busy), ["mint", "mint"]);
  await refresh(30_000);
  await beat(44_999);
  assert.deepEqual(steps(busy), ["mint", "mint"]);
  await beat(45_000);
  assert.deepEqual(steps(busy), ["mint", "mint", "mint"]);
  assert.deepEqual(steps(accepted), ["mint", "status", "status", "status", "status"]);
  live.demand("pane", false);
});

// ---- feed (cache, in-flight guard, per-source degrade) ----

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
  assert.match(snap.sources.tasks.error, /cw tasks: expected array/);
});

test("feed rejects malformed ticket rows and Status maps before accepting them", async () => {
  /** @type {{name:string,override:()=>unknown,pattern:RegExp}[]} */
  const cases = [
    { name: "tasks", override: () => [null], pattern: /cw tasks\[0\]/ },
    { name: "peek", override: () => [{ ticket: "", client: "alpha" }], pattern: /cw peek\[0\]\.ticket/ },
    { name: "status", override: () => ({ alpha: { needs_attn: "many" } }), pattern: /cw status\."alpha"\.needs_attn/ },
    { name: "status", override: () => ({ "   ": {} }), pattern: /cw status\." {3}"/ },
  ];
  for (const { name, override, pattern } of cases) {
    /** @type {Record<string, () => unknown>} */
    const overrides = {};
    overrides[name] = override;
    const feed = createFeed({ run: fakeRun(overrides).run });
    const snapshot = await feed.get({ wait: true });
    assert.equal(snapshot.sources[name].ok, false);
    assert.match(snapshot.sources[name].error, pattern);
  }
});

test("board starts empty and publishes a roster only after both source outcomes settle", async () => {
  const gates = makeAttemptGates();
  const first = Object.fromEntries(["tasks", "peek", "status", "sessions"].map((name) => [name, gates.arm(name)]));
  const feed = createFeed({ run: fakeRun(gates.overrides).run, now: () => 0, intervalMs: 20_000 });
  const initial = feed.refreshDue();
  const before = await feed.get();
  assert.equal(before.board.sequence, 0);
  assert.equal(before.board.roster.state, "empty");
  assert.equal(before.board.roster.publishedAt, null);
  for (const name of ["tasks", "peek", "status", "sessions"]) {
    assert.deepEqual(before.board.sources[name], {
      ok: false,
      attemptAt: null,
      settledAt: null,
      okAt: null,
      dataAt: null,
      stale: true,
      error: null,
    });
  }
  const data = captured();
  first.peek.resolve(data.peek);
  await initial.peek;
  assert.equal((await feed.get()).board.sequence, 0);
  first.tasks.resolve(data.tasks);
  await initial.tasks;
  first.status.resolve(data.status);
  first.sessions.resolve(data.sessions);
  await Promise.all([initial.status, initial.sessions]);
  const paired = await feed.get();
  assert.equal(paired.board.sequence, 1);
  assert.equal(paired.board.roster.state, "paired");
  assert.equal(paired.board.sources.tasks.dataAt, 0);
  assert.equal(paired.board.sources.peek.dataAt, 0);
  assert.ok(paired.board.instanceId);
});

test("settled fast roster results reach the rail before the pair barrier", async () => {
  const gates = makeAttemptGates();
  const gates0 = Object.fromEntries(["tasks", "peek", "status", "sessions"].map((name) => [name, gates.arm(name)]));
  let now = 0;
  const { run, calls } = fakeRun(gates.overrides);
  const feed = createFeed({ run, now: () => now, intervalMs: 20_000 });
  const started = feed.refreshDue();
  const data = captured();
  gates0.tasks.resolve(data.tasks);
  gates0.peek.resolve(data.peek);
  gates0.status.resolve(data.status);
  gates0.sessions.resolve(data.sessions);
  await Promise.all(Object.values(started));
  const settled = [];
  const unsubscribe = feed.onRosterSettlement((name) => settled.push(name));
  feed.onRosterSettlement(() => {
    throw new Error("observer");
  });
  const baseline = feed.snapshot().board;
  const first = baseline.sequence;
  const baselineTickets = baseline.clients
    .flatMap((client) => client.tickets)
    .map((ticket) => `${ticket.client}/${ticket.ticketId}`)
    .sort();
  now = 20_000;
  const gates1 = Object.fromEntries(["tasks", "peek", "status", "sessions"].map((name) => [name, gates.arm(name)]));
  const next = feed.refreshDue();
  gates1.peek.resolve([{ ticket: "fast", client: "client-a", recommend: "STOP" }]);
  await next.peek;
  const partial = await feed.get();
  assert.ok(partial.clients.flatMap((client) => client.tickets).some((ticket) => ticket.ticketId === "fast"));
  assert.equal(partial.board.sequence, first);
  now = 40_001;
  const callCount = calls.length;
  assert.equal(feed.snapshot().board.sequence, first);
  assert.deepEqual(settled, ["peek"]);
  assert.equal(calls.length, callCount);
  const during = feed.refreshDue();
  assert.equal(during.tasks, next.tasks);
  assert.equal(during.peek, undefined, "a fast leg cannot start while its partner is pending");
  assert.equal(calls.length, callCount);
  gates1.tasks.reject(new Error("tasks unavailable"));
  await next.tasks;
  const retained = feed.snapshot().board;
  assert.equal(retained.sequence, first + 1);
  assert.equal(retained.roster.state, "retained");
  assert.deepEqual(
    retained.clients
      .flatMap((client) => client.tickets)
      .map((ticket) => `${ticket.client}/${ticket.ticketId}`)
      .sort(),
    baselineTickets,
  );
  assert.equal(retained.sources.tasks.error, "tasks unavailable");
  assert.equal(retained.sources.peek.ok, true);
  assert.deepEqual(settled, ["peek", "tasks"]);
  unsubscribe();
  gates1.status.resolve(data.status);
  gates1.sessions.resolve(data.sessions);
  await Promise.all([next.status, next.sessions]);
  now = 40_002;
  const retry = Object.fromEntries(["tasks", "peek", "status", "sessions"].map((name) => [name, gates.arm(name)]));
  const recovery = feed.get({ wait: true });
  for (const [name, gate] of Object.entries(retry)) gate.resolve(data[name]);
  const healthy = (await recovery).board;
  assert.equal(healthy.sequence, first + 2);
  assert.equal(healthy.roster.state, "paired");
  assert.notEqual(createFeed({ run }).snapshot().board.instanceId, healthy.instanceId);
  assert.deepEqual(settled, ["peek", "tasks"]);
});

test("a board projection error preserves the preceding pair and the successful command outcomes", async (t) => {
  t.mock.method(console, "error", () => {});
  const input = makeLinkCandidates();
  const error = new Error("binding serialization failed");
  let now = 0;
  const gates = makeAttemptGates();
  const { run } = fakeRun(gates.overrides);
  const feed = createFeed({ run, now: () => now, intervalMs: 20 });
  const arm = () => Object.fromEntries(["tasks", "peek", "status", "sessions"].map((name) => [name, gates.arm(name)]));
  const initial = arm();
  const starting = feed.refreshDue();
  initial.tasks.resolve(input.tasks);
  initial.peek.resolve([]);
  initial.status.resolve({});
  initial.sessions.resolve([
    {
      ...input.sessions[0],
      started_at: {
        toJSON() {
          throw error;
        },
      },
    },
    input.sessions[1],
  ]);
  await Promise.all(Object.values(starting));
  const baseline = (await feed.get()).board;

  now = 20;
  const next = arm();
  const refreshing = feed.refreshDue();
  next.peek.resolve(input.peek);
  await refreshing.peek;
  const rejected = assert.rejects(refreshing.tasks, (actual) => actual === error);
  next.tasks.resolve(input.tasks);
  await rejected;
  const after = await feed.get();
  const { latestSettlements: afterSettlements, ...afterPair } = after.board;
  const { latestSettlements: baselineSettlements, ...baselinePair } = baseline;
  assert.deepEqual(afterPair, baselinePair);
  assert.deepEqual(afterSettlements, {
    tasks: { ok: true, attemptAt: 20, settledAt: 20, error: null },
    peek: { ok: true, attemptAt: 20, settledAt: 20, error: null },
  });
  assert.deepEqual(baselineSettlements.tasks, { ok: true, attemptAt: 0, settledAt: 0, error: null });
  assert.deepEqual(after.sources.tasks, { ok: true, okAt: 20, error: null });
  assert.deepEqual(after.sources.peek, { ok: true, okAt: 20, error: null });
  assert.equal(after.clients[0].tickets[0].session, input.sessions[0].id);

  next.status.resolve({});
  next.sessions.resolve(input.sessions);
  await Promise.all([refreshing.status, refreshing.sessions]);
  now = 40;
  const retry = arm();
  const recovering = feed.refreshDue();
  retry.tasks.resolve(input.tasks);
  await recovering.tasks;
  const recovered = (await feed.get()).board;
  assert.equal(recovered.sequence, baseline.sequence + 1);
  assert.equal(recovered.sources.peek.attemptAt, 20);
  assert.equal(recovered.clients[0].tickets[0].links.state, "verified");
  retry.peek.resolve(input.peek);
  retry.status.resolve({});
  retry.sessions.resolve(input.sessions);
  await Promise.all(Object.values(recovering));
});
