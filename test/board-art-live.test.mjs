import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createBoardArtLive, liveIdentity, liveProfile } from "../board-art-live.mjs";
import { createFeed } from "../cw_feed.mjs";
import { deferred, makeLiveFamily } from "./board-art-fixtures.mjs";
import { captured, fakeRun, makeAttemptGates } from "./cw-captures.mjs";

test("D-10 alias and profile vectors use the unsigned digest prefix", () => {
  assert.equal(liveIdentity("alpha", "42")?.alias, "4169cd04d087978f");
  assert.equal(
    liveProfile(
      "alpha",
      "42",
      Array.from({ length: 8 }, (_, i) => `p${i}`),
    ),
    "p7",
  );
  assert.equal(liveIdentity("á", "123")?.alias, "6b3e93e395122fd5");
  assert.equal(liveProfile("á", "123", ["p0", "p1", "p2"]), "p1");
});

test("ambiguous and ill-formed identities are excluded from live art", () => {
  assert.equal(liveIdentity("a:b", "c"), null);
  assert.equal(liveIdentity("a", "b:c"), null);
  assert.equal(liveIdentity("\ud800", "x"), null);
  assert.equal(liveIdentity("x", "\udfff"), null);
  assert.equal(liveIdentity("x", "\ud800"), null);
  assert.equal(liveIdentity("\udfff", "x"), null);
  assert.equal(liveProfile("x", "y", []), null);
});

const alpha = { client: "alpha", ticketId: "42" };
const beta = { client: "beta", ticketId: "7" };
const alphaAlias = liveIdentity(alpha.client, alpha.ticketId).alias;
const betaAlias = liveIdentity(beta.client, beta.ticketId).alias;

/** @typedef {Parameters<typeof createBoardArtLive>[0]} LiveOptions */
/** @param {{
 * tickets?:Array<typeof alpha>, identify?:typeof liveIdentity,
 * mint?:LiveOptions["transport"]["mint"], status?:()=>ReturnType<LiveOptions["transport"]["familyStatus"]>,
 * lookup?:LiveOptions["cache"]["lookup"], asset?:LiveOptions["transport"]["familyAsset"],
 * profiles?:LiveOptions["profiles"], sourceFeed?:LiveOptions["feed"]
 * }} [options] */
function harness({
  tickets = [alpha],
  identify = liveIdentity,
  mint = async (_alias, _profile, _options) => 202,
  status = async () => ({ state: "ready", reason: null }),
  lookup = async (_ticket) => "miss",
  asset = async (_alias, path) => makeLiveFamily().get(path),
  profiles = async () => ["a", "b", "c"],
  sourceFeed,
} = {}) {
  let now = 0;
  let sequence = 1;
  let instanceId = "start";
  let state = "paired";
  let recentFailure = false;
  const listeners = new Set();
  const calls = [];
  const feed = {
    snapshot() {
      const good = { attemptAt: sequence, settledAt: sequence, dataAt: sequence, ok: true, stale: false };
      return {
        board: {
          instanceId,
          sequence,
          roster: { state, stale: state !== "paired", publishedAt: 0 },
          clients: [{ tickets }],
          sources: { tasks: good, peek: good, status: { ok: false }, sessions: { ok: false } },
          latestSettlements: { tasks: recentFailure ? { ...good, ok: false } : good, peek: good },
        },
      };
    },
    onRosterSettlement(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const live = createBoardArtLive({
    feed: sourceFeed ?? feed,
    identify,
    now: () => now,
    profiles,
    cache: {
      lookup,
      read: async (_ticket, path) => makeLiveFamily().get(path),
      publish: async (_ticket, assets, current) => {
        assert.deepEqual(assets, makeLiveFamily());
        calls.push(["published"]);
        return current();
      },
    },
    transport: {
      async mint(alias, profile, options) {
        assert.ok(options.current());
        calls.push(["mint", alias, profile]);
        return mint(alias, profile, options);
      },
      async familyStatus(alias, _options) {
        calls.push(["status", alias]);
        return status();
      },
      async familyAsset(alias, path, _options) {
        calls.push(["asset", alias, path]);
        return asset(alias, path, _options);
      },
    },
  });
  return {
    live,
    calls,
    clock: (value) => {
      now = value;
    },
    roster(next, { freshness = "paired", replaced = false, failedLeg = false } = {}) {
      tickets = next;
      state = freshness;
      recentFailure = failedLeg;
      if (replaced) instanceId += "-new";
      if (!failedLeg) sequence++;
      for (const listener of listeners) listener("tasks");
    },
    async beat(lease = "pane") {
      const ready = live.demand(lease, true);
      await settle();
      return ready;
    },
  };
}

test("leases share one alias flight and require continuous visibility for local delivery", async () => {
  const held = deferred();
  let signal;
  const h = harness({
    mint: async (_alias, _profile, options) => {
      signal = options.signal;
      await held.promise;
      return 200;
    },
  });
  assert.equal(await h.live.read(alphaAlias, "0.png"), null);
  await h.beat("one");
  await h.beat("two");
  assert.deepEqual(h.calls, [["mint", alphaAlias, liveProfile("alpha", "42", ["a", "b", "c"])]]);
  h.live.demand("one", false);
  assert.equal(signal.aborted, false);
  held.resolve();
  await settle();
  await h.beat("two");
  assert.deepEqual(
    h.calls.slice(1).map(([type]) => type),
    ["status", "asset", "asset", "asset", "asset", "asset", "published"],
  );
  assert.deepEqual(await h.beat("two"), [{ ...alpha, alias: alphaAlias }]);
  assert.ok(await h.live.read(alphaAlias, "0.png"));
  h.clock(45_000);
  assert.equal(await h.live.read(alphaAlias, "0.png"), null);
  assert.equal(await harness({ lookup: async () => "ready" }).live.read(alphaAlias, "0.png"), null);
});

test("lease limits permit renewal and release, and expiry cancels held work", async () => {
  const held = deferred();
  let signal;
  const h = harness({
    mint: async (_alias, _profile, options) => {
      signal = options.signal;
      await held.promise;
      return 202;
    },
  });
  for (let i = 0; i < 64; i++) assert.deepEqual(h.live.demand(String(i), true), []);
  await settle();
  assert.equal(h.live.demand("excess", true), null);
  assert.deepEqual(await h.beat("0"), []);
  h.live.demand("1", false);
  assert.deepEqual(await h.beat("excess"), []);
  h.clock(44_999);
  await h.live.read(alphaAlias, "0.png");
  assert.equal(signal.aborted, false);
  h.clock(45_000);
  await h.live.read(alphaAlias, "0.png");
  assert.equal(signal.aborted, true);
  held.resolve();
  await settle();
  assert.equal(h.calls.length, 1);
});

test("visibility, roster gaps, conflicts and a replaced feed suppress stale work", async () => {
  const heldFile = deferred();
  const h = harness({
    asset: async (_alias, path) => {
      if (path === "metadata.json") await heldFile.promise;
      return makeLiveFamily().get(path);
    },
  });
  for (const freshness of ["empty", "provisional", "retained"]) {
    h.roster(freshness === "empty" ? [] : [alpha], { freshness });
    await h.beat();
  }
  assert.deepEqual(h.calls, []);
  h.roster([alpha]);
  await h.beat();
  await h.beat();
  assert.equal(h.calls.at(-1)[0], "asset");
  h.roster([alpha], { failedLeg: true });
  h.roster([]);
  h.roster([alpha], { replaced: true });
  heldFile.resolve();
  await settle();
  assert.equal(h.calls.filter(([type]) => type === "asset").length, 1);
  assert.ok(!h.calls.some(([type]) => type === "published"));
  await h.beat();
  assert.equal(h.calls.at(-1)[0], "mint");
  h.live.demand("pane", false);
  const conflicting = harness({ lookup: async () => "conflict" });
  await conflicting.beat();
  await conflicting.beat();
  assert.deepEqual(conflicting.calls, []);
});

test("collisions outside the admission cap invalidate existing ready aliases", async () => {
  const collision = { client: "zzz", ticketId: "collision" };
  const h = harness({
    lookup: async () => "ready",
    identify: (client, ticketId) => {
      const binding = liveIdentity(client, ticketId);
      return client === collision.client ? { ...binding, alias: alphaAlias } : binding;
    },
  });
  await h.beat();
  assert.deepEqual(await h.beat(), [{ ...alpha, alias: alphaAlias }]);
  const others = Array.from({ length: 65 }, (_, i) => ({ client: "middle", ticketId: String(i).padStart(2, "0") }));
  h.roster([alpha, ...others, collision]);
  assert.equal(await h.live.read(alphaAlias, "0.png"), null);
  for (let i = 0; i < 16; i++) await h.beat();
  const ready = await h.beat();
  assert.equal(ready.length, 64);
  assert.ok(ready.every(({ client, alias }) => client === "middle" && alias !== alphaAlias));
});

test("503 backoff caps at 120 seconds and an independent alias can finish", async () => {
  const h = harness({ tickets: [alpha, beta], mint: async (alias) => (alias === alphaAlias ? 503 : 202) });
  await h.beat();
  await h.beat();
  assert.deepEqual(await h.beat(), [{ ...beta, alias: betaAlias }]);
  let attempts = 1;
  let lastDue = 0;
  for (const due of [15_000, 45_000, 105_000, 225_000, 345_000]) {
    for (let tick = lastDue + 15_000; tick < due; tick += 15_000) {
      h.clock(tick);
      await h.beat();
    }
    h.clock(due - 1);
    await h.beat();
    assert.equal(h.calls.filter(([type, id]) => type === "mint" && id === alphaAlias).length, attempts);
    h.clock(due);
    await h.beat();
    assert.equal(h.calls.filter(([type, id]) => type === "mint" && id === alphaAlias).length, ++attempts);
    lastDue = due;
  }
});

test("an uncertain POST checks status, a forgotten alias can retry, and terminal outcomes persist", async () => {
  let mints = 0;
  let checks = 0;
  const h = harness({
    mint: async () => {
      if (++mints === 1) throw new Error("response lost");
      return 200;
    },
    status: async () => (++checks === 1 ? null : { state: "failed", reason: "fixture" }),
  });
  await h.beat();
  h.clock(14_999);
  await h.beat();
  assert.equal(checks, 0);
  h.clock(15_000);
  await h.beat();
  assert.equal(checks, 1);
  h.clock(30_000);
  await h.beat();
  assert.equal(mints, 1);
  h.clock(45_000);
  await h.beat();
  assert.equal(mints, 2);
  await h.beat();
  assert.equal(checks, 2);
  h.live.demand("pane", false);
  h.clock(100_000);
  await h.beat();
  assert.equal(h.calls.length, 4);
  const invalid = harness({ mint: async () => 400 });
  await invalid.beat();
  invalid.clock(121_000);
  await invalid.beat();
  assert.equal(invalid.calls.length, 1);
  for (const terminal of [h, invalid]) {
    const calls = terminal.calls.length;
    terminal.roster([alpha], { failedLeg: true });
    terminal.roster([alpha], { freshness: "retained" });
    assert.deepEqual(await terminal.beat(), []);
    terminal.roster([alpha]);
    await terminal.beat();
    assert.equal(terminal.calls.length, calls);
    terminal.roster([]);
    terminal.roster([alpha]);
    await terminal.beat();
    assert.equal(terminal.calls.length, calls + 1);
  }
});

test("a conflict discovered after profile bootstrap prevents the first Home request", { timeout: 2000 }, async () => {
  const started = deferred();
  const hold = deferred();
  /** @type {"miss"|"conflict"|"ready"} */ let state = "miss";
  const h = harness({
    lookup: async () => state,
    profiles: async () => {
      started.resolve();
      await hold.promise;
      return ["a"];
    },
  });
  await h.beat();
  await started.promise;
  state = "conflict";
  hold.resolve();
  await settle();
  assert.deepEqual(await h.beat(), []);
  assert.deepEqual(h.calls, []);
  state = "ready";
  await h.beat();
  assert.deepEqual(await h.beat(), [{ ...alpha, alias: alphaAlias }]);
  assert.deepEqual(h.calls, []);
});

for (const firstSource of ["tasks", "peek"]) {
  for (const failure of [null, "tasks"]) {
    test(`the real feed suspends live art when ${firstSource} settles first (failure: ${failure})`, async () => {
      const data = captured();
      const gates = makeAttemptGates();
      const arms = () => Object.fromEntries(Object.keys(data).map((name) => [name, gates.arm(name)]));
      let now = 0;
      const { run, calls } = fakeRun(gates.overrides);
      const feed = createFeed({ run, now: () => now++ });
      const first = arms();
      const initial = feed.get({ wait: true });
      for (const [name, gate] of Object.entries(first)) gate.resolve(data[name]);
      const { board } = await initial;
      assert.notEqual(board.sources.tasks.attemptAt, board.sources.peek.attemptAt);
      const tickets = board.clients.flatMap(({ tickets }) => tickets).slice(0, 2);
      const [{ client, ticketId }] = tickets;
      const { alias } = liveIdentity(client, ticketId);
      const signals = [];
      const hold = deferred();
      const h = harness({
        sourceFeed: feed,
        identify: (c, id) => (tickets.some((t) => t.client === c && t.ticketId === id) ? liveIdentity(c, id) : null),
        lookup: async (ticket) => (ticket.alias === alias ? "ready" : "miss"),
        status: async () => Promise.reject(new Error("Home unavailable")),
        mint: async (_alias, _profile, { signal }) => {
          signals.push(signal);
          await hold.promise;
          return 202;
        },
      });
      await h.beat();
      assert.ok(signals.length > 0);
      assert.deepEqual(await h.beat(), [{ client, ticketId, alias }]);
      assert.equal(calls.length, 4);
      now += 20_000;
      const next = arms();
      const pending = feed.refreshDue();
      const settleSource = (source) => {
        if (source === failure) next[source].reject(new Error(`${source} down`));
        else next[source].resolve(data[source]);
      };
      settleSource(firstSource);
      await pending[firstSource];
      assert.ok(signals.every((signal) => signal.aborted));
      assert.equal(await h.live.read(alias, "0.png"), null);
      hold.resolve();
      await settle();
      const sent = signals.length;
      assert.deepEqual(await h.beat(), []);
      assert.equal(signals.length, sent);
      settleSource(firstSource === "tasks" ? "peek" : "tasks");
      for (const name of ["status", "sessions"]) settleSource(name);
      await Promise.all(Object.values(pending));
      assert.equal(feed.snapshot().board.roster.state, failure ? "retained" : "paired");
      assert.deepEqual(await h.beat(), []);
      assert.deepEqual(await h.beat(), failure ? [] : [{ client, ticketId, alias }]);
      assert.ok(h.calls.every(([, requested]) => requested !== alias));
      h.live.demand("pane", false);
    });
  }
}
