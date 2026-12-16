import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { createAgentsReader, verifyUpgradeIdentity, withValidatedCwSessionIds } from "../claude-agents.mjs";
import { createFeed } from "../cw_feed.mjs";
import { fakeRun } from "./cw-captures.mjs";
import { makeLinkCandidates } from "./cw-link-fixtures.mjs";

test("the feed allocates bindings only for valid Claude identities and keeps verified labels", async () => {
  for (const [invalidRole, field, value] of [
    ["parent", "claude_session_id", "22222222-2222-0222-8222-222222222222"],
    ["worker", "claude_session_id", "11111111-1111-4111-7111-111111111111"],
    ["worker", "surface_ref", "cw-worker-0001"],
  ]) {
    const { tasks, peek, sessions } = makeLinkCandidates();
    const invalid = sessions[invalidRole === "worker" ? 0 : 1];
    const validRole = invalidRole === "worker" ? "parent" : "worker";
    const valid = sessions[validRole === "worker" ? 0 : 1];
    invalid[field] = value;
    const { run } = fakeRun({ tasks: () => tasks, peek: () => peek, sessions: () => sessions, status: () => ({}) });
    const feed = createFeed({ run: withValidatedCwSessionIds(run), now: () => 100 });
    const { board } = await feed.get({ wait: true });
    const { links } = board.clients[0].tickets[0];
    assert.equal(links.state, "verified");
    assert.equal(links.current[invalidRole].label, invalid.name);
    assert.equal(links.current[invalidRole].cwSessionId, invalid.id);
    assert.equal(links.targets[invalidRole], null);
    assert.deepEqual(links.targets[validRole], {
      bindingId: `${board.instanceId}:1`,
      surfaceRef: valid.surface_ref,
      expectedSessionId: valid.claude_session_id,
    });
  }
});

test("agents reader caches regular reads, bypasses completed cache when fresh, and shares inflight reads", async () => {
  let now = 100;
  let calls = 0;
  const readers = [];
  const reader = createAgentsReader({
    now: () => now,
    run: () => {
      calls += 1;
      return new Promise((resolve) => readers.push(resolve));
    },
  });
  const first = reader.list();
  const shared = reader.list({ fresh: true });
  assert.equal(calls, 1);
  readers.shift()([1]);
  assert.deepEqual(await first, [1]);
  assert.deepEqual(await shared, [1]);
  assert.deepEqual(await reader.list(), [1]);
  const fresh = reader.list({ fresh: true });
  assert.equal(calls, 2);
  readers.shift()([2]);
  assert.deepEqual(await fresh, [2]);
  now += 2000;
  const expired = reader.list();
  assert.equal(calls, 3);
  readers.shift()([3]);
  assert.deepEqual(await expired, [3]);
});

test("failed agents reads recover on the next request", async () => {
  let calls = 0;
  const reader = createAgentsReader({
    now: () => 0,
    run: async () => {
      calls += 1;
      if (calls === 1) throw new Error("offline");
      return [];
    },
  });
  await assert.rejects(reader.list(), /offline/);
  assert.deepEqual(await reader.list(), []);
});

test("connect-time identity guard waits for an observation started after an older query", async () => {
  const uuid = "11111111-1111-4111-8111-111111111111";
  let calls = 0;
  const resolve = [];
  const reader = createAgentsReader({
    run: () => {
      calls += 1;
      return new Promise((done) => resolve.push(done));
    },
  });
  const earlier = reader.list();
  const socket = /** @type {Pick<EventEmitter, "once" | "removeListener"> & { destroyed: boolean }} */ (
    Object.assign(new EventEmitter(), { destroyed: false })
  );
  const checked = verifyUpgradeIdentity(socket, "11111111", uuid, reader.list);
  assert.equal(calls, 1);
  resolve.shift()([
    { id: "11111111", sessionId: "22222222-2222-4222-8222-222222222222", kind: "background", state: "working" },
  ]);
  await earlier;
  await Promise.resolve();
  assert.equal(calls, 2);
  resolve.shift()([{ id: "11111111", sessionId: uuid, kind: "background", state: "working" }]);
  assert.equal(await checked, 0);
});
