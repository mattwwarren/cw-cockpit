import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { readFile, rm, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { test } from "node:test";
import { setImmediate as settle } from "node:timers/promises";
import { createBoardArtCache } from "../board-art-cache.mjs";
import { createBoardArtLive, liveIdentity } from "../board-art-live.mjs";
import { createLiveCache, requestFingerprint } from "../board-art-live-cache.mjs";
import { validatePng } from "../board-art-png.mjs";
import { createFeed } from "../cw_feed.mjs";
import { deferred, makeLiveFamily, makePack, makePng } from "./board-art-fixtures.mjs";
import { captured, fakeRun, makeAttemptGates } from "./cw-captures.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();
const origin = "https://fixture.example";
const current = () => true;
const none = () => new Set();

/** @param {string} cacheBase @param {string} [artUrl] */
function diskAt(cacheBase, artUrl = origin) {
  const { disk } = createBoardArtCache({ artUrl, cacheBase });
  assert.ok(disk);
  return disk;
}

function binding(client = "alpha", ticketId = "42") {
  const result = liveIdentity(client, ticketId);
  assert.ok(result);
  return result;
}

test("fingerprints hash the full UTF-8 tuple and conflicts survive corrupt or missing blobs", async () => {
  const client = "á";
  const id = "123";
  assert.equal(requestFingerprint(client, id), createHash("sha256").update('["á","123"]', "utf8").digest("hex"));
  const disk = diskAt(temp.fresh());
  const cache = createLiveCache(disk);
  const other = binding(client, id);
  const conflict = { alias: other.alias, fingerprint: requestFingerprint("peer", id) };
  const family = makeLiveFamily();
  assert.equal(await cache.publish(conflict, family, current, none), true);
  const path = join(disk.root, "live-index.json");
  const index = await readFile(path);
  const { sha256 } = JSON.parse(index.toString())[other.alias].files[0];
  await rm(join(disk.root, `live-${sha256}`));
  assert.equal(await cache.lookup(other), "conflict");
  assert.equal(await cache.lookup(conflict), "miss");
  assert.equal(await cache.publish(other, family, current, none), false);
  assert.deepEqual(await readFile(path), index);
});

test("publish validates the complete family before indexing it, then reopens offline by origin", async () => {
  const base = temp.fresh();
  const disk = diskAt(base);
  const cache = createLiveCache(disk);
  const ticket = binding();
  const good = makeLiveFamily();
  assert.equal(await cache.publish(ticket, good, current, none), true);
  const path = join(disk.root, "live-index.json");
  const index = await readFile(path);
  for (const [file, bytes] of [
    ["metadata.json", Buffer.from("{}")],
    ["3.png", makePng({ width: 257 })],
    ["0.png", Buffer.from("truncated")],
  ]) {
    const bad = new Map(good);
    bad.set(String(file), Buffer.from(bytes));
    await assert.rejects(cache.publish(ticket, bad, current, none));
    assert.deepEqual(await readFile(path), index);
  }
  const incomplete = new Map(good);
  incomplete.delete("1.png");
  await assert.rejects(cache.publish(ticket, incomplete, current, none));
  assert.equal(await cache.publish(ticket, good, () => false, none), false);
  assert.deepEqual(await readFile(path), index);
  const reopened = createLiveCache(diskAt(base, "https://FIXTURE.example/"));
  assert.equal(await reopened.lookup(ticket), "ready");
  assert.deepEqual(await reopened.read(ticket, "3.png"), good.get("3.png"));
  assert.equal(await createLiveCache(diskAt(base, "https://other.example")).lookup(ticket), "miss");
});

test("invalid index, missing digests and symlinks are disposable misses", async () => {
  const disk = diskAt(temp.fresh());
  const cache = createLiveCache(disk);
  const ticket = binding();
  const family = makeLiveFamily();
  await cache.publish(ticket, family, current, none);
  const path = join(disk.root, "live-index.json");
  const original = await readFile(path);
  const modified = JSON.parse(original.toString());
  const file = modified[ticket.alias].files[1];
  const blob = join(disk.root, `live-${file.sha256}`);
  await writeFile(blob, "broken");
  assert.equal(await cache.lookup(ticket), "miss");
  await rm(blob);
  await symlink(path, blob);
  assert.equal(await cache.read(ticket, "0.png"), null);
  await cache.publish(ticket, family, current, none);
  assert.equal(await cache.lookup(ticket), "ready");
  file.bytes = Number.MAX_SAFE_INTEGER;
  await writeFile(path, JSON.stringify(modified));
  assert.equal(await cache.lookup(ticket), "miss");
  await rm(path);
  await symlink(join(disk.root, "nonexistent"), path);
  assert.equal(await cache.lookup(ticket), "miss");
});

test("pruning counts base blobs, retains eligible bindings and leaves owned bytes decodable", async () => {
  const disk = diskAt(temp.fresh());
  const ticket = binding();
  const peer = binding("other");
  const family = makeLiveFamily();
  const old = createLiveCache(disk);
  await old.publish(ticket, family, current, none);
  const bytes = await old.read(ticket, "3.png");
  assert.ok(bytes);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const baseBlob = join(disk.root, "f".repeat(64));
  await writeFile(baseBlob, Buffer.alloc(4096));
  const small = createLiveCache(disk, { targetBytes: 2048 });
  const replacement = makeLiveFamily();
  replacement.set("3.png", makePng({ width: 29 }));
  await small.publish(peer, replacement, current, () => new Set([ticket.alias]));
  assert.equal(await small.lookup(ticket), "ready");
  await small.publish(peer, replacement, current, none);
  assert.equal(await small.lookup(ticket), "miss");
  await assert.rejects(readFile(join(disk.root, `live-${digest}`)), { code: "ENOENT" });
  assert.deepEqual(await readFile(baseBlob), Buffer.alloc(4096));
  await validatePng(bytes, "sprite", { used: 0 });
  assert.equal(await small.lookup({ ...ticket, fingerprint: peer.fingerprint }), "miss");
});

test("pruning preserves a family that becomes eligible before eviction", async () => {
  const disk = diskAt(temp.fresh());
  const ticket = binding();
  const original = makeLiveFamily();
  const cache = createLiveCache(disk);
  assert.equal(await cache.publish(ticket, original, current, none), true);
  const protect = new Set();
  let indexWrites = 0;
  const small = createLiveCache(
    {
      ...disk,
      async write(name, bytes, guard) {
        if (name === "live-index.json" && ++indexWrites === 2) protect.add(ticket.alias);
        return disk.write(name, bytes, guard);
      },
    },
    { targetBytes: 0 },
  );
  const replacement = makeLiveFamily();
  replacement.set("3.png", makePng({ width: 29 }));
  assert.equal(await small.publish(binding("other"), replacement, current, () => protect), true);
  assert.equal(indexWrites, 2);
  assert.deepEqual(await small.read(ticket, "3.png"), original.get("3.png"));
});

test("pruning protects the committed roster while a live feed refresh is unpaired", { timeout: 3000 }, async () => {
  const gates = makeAttemptGates();
  const data = captured();
  let now = 0;
  const feed = createFeed({ run: fakeRun({ peek: gates.overrides.peek }).run, now: () => now });
  gates.arm("peek").resolve(data.peek);
  const { board } = await feed.get({ wait: true });
  const [kept, incoming] = board.clients
    .flatMap(({ tickets }) => tickets)
    .map(({ client, ticketId }) => binding(client, ticketId));
  const disk = diskAt(temp.fresh());
  const original = makeLiveFamily();
  await createLiveCache(disk).publish(kept, original, current, none);
  const indexed = deferred();
  const resume = deferred();
  const finished = deferred();
  const cache = createLiveCache(
    {
      ...disk,
      async write(name, bytes, guard) {
        const saved = await disk.write(name, bytes, guard);
        if (name === "live-index.json") {
          indexed.resolve();
          await resume.promise;
        }
        return saved;
      },
    },
    { targetBytes: 0 },
  );
  const replacement = makeLiveFamily();
  replacement.set("3.png", makePng({ width: 29 }));
  const live = createBoardArtLive({
    feed,
    now: () => now,
    identify(client, ticketId) {
      const identity = liveIdentity(client, ticketId);
      return identity?.alias === kept.alias || identity?.alias === incoming.alias ? identity : null;
    },
    cache: {
      ...cache,
      lookup: async (ticket) => (ticket.alias === incoming.alias ? "miss" : "conflict"),
      async publish(...args) {
        const result = await cache.publish(...args);
        finished.resolve(result);
        return result;
      },
    },
    profiles: async () => ["a"],
    transport: {
      async mint(_alias, _profile, options) {
        assert.ok(options.current());
        return 202;
      },
      familyStatus: async () => ({ state: "ready", reason: null }),
      familyAsset: async (_alias, path) => replacement.get(path),
    },
  });
  live.demand("pane", true);
  await settle();
  live.demand("pane", true);
  await indexed.promise;
  now += 20_000;
  const peek = gates.arm("peek");
  const pending = feed.refreshDue();
  await pending.tasks;
  resume.resolve();
  assert.equal(await finished.promise, false);
  assert.deepEqual(await cache.read(kept, "3.png"), original.get("3.png"));
  peek.resolve(data.peek);
  await Promise.all(Object.values(pending));
  live.demand("pane", false);
});

test("a GET misses if the indexed descriptor changes during a verified byte read", async () => {
  const disk = diskAt(temp.fresh());
  const ticket = binding();
  const writer = createLiveCache(disk);
  const original = makeLiveFamily();
  const received = deferred();
  const release = deferred();
  await writer.publish(ticket, original, current, none);
  const reader = createLiveCache({
    ...disk,
    async read(name, limit, options) {
      const item = await disk.read(name, limit, options);
      if (name.startsWith("live-") && name !== "live-index.json") {
        received.resolve();
        await release.promise;
      }
      return item;
    },
  });
  const pending = reader.read(ticket, "0.png");
  await received.promise;
  const replacement = makeLiveFamily();
  replacement.set("0.png", makePng({ width: 12 }));
  assert.equal(await writer.publish(ticket, replacement, current, none), true);
  release.resolve();
  assert.equal(await pending, null);
  assert.deepEqual(await reader.read(ticket, "0.png"), replacement.get("0.png"));
});

test("a ready family GET survives another alias publishing during an index read", { timeout: 3000 }, async (t) => {
  const disk = diskAt(temp.fresh());
  const cache = createLiveCache(disk);
  const ticket = binding();
  const family = makeLiveFamily();
  assert.equal(await cache.publish(ticket, family, current, none), true);
  const opened = deferred();
  const resume = deferred();
  const open = fs.open;
  let hold = true;
  const mock = t.mock.method(fs, "open", async (path, flags, mode) => {
    const handle = await open(path, flags, mode);
    if (hold && path === join(disk.root, "live-index.json")) {
      hold = false;
      opened.resolve();
      await resume.promise;
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  const pending = cache.read(ticket, "0.png");
  await opened.promise;
  try {
    assert.equal(await cache.publish(binding("other"), family, current, none), true);
  } finally {
    resume.resolve();
  }
  assert.deepEqual(await pending, family.get("0.png"));
});

test("an interrupted or abandoned index write leaves the last good family readable", async () => {
  const disk = diskAt(temp.fresh());
  const ticket = binding();
  const writer = createLiveCache(disk);
  const original = makeLiveFamily();
  const replacement = makeLiveFamily();
  replacement.set("0.png", makePng({ width: 8 }));
  await writer.publish(ticket, original, current, none);
  const interrupted = createLiveCache({
    ...disk,
    async write(name, bytes, guard) {
      if (name === "live-index.json") throw new Error("fixture write failure");
      return disk.write(name, bytes, guard);
    },
  });
  await assert.rejects(interrupted.publish(ticket, replacement, current, none), /fixture write failure/);
  const atIndex = deferred();
  const resume = deferred();
  let eligible = true;
  const abandoned = createLiveCache({
    ...disk,
    async write(name, bytes, guard) {
      if (name === "live-index.json") {
        atIndex.resolve();
        await resume.promise;
      }
      return disk.write(name, bytes, guard);
    },
  });
  const pending = abandoned.publish(ticket, replacement, () => eligible, none);
  await atIndex.promise;
  eligible = false;
  resume.resolve();
  assert.equal(await pending, false);
  assert.deepEqual(await writer.read(ticket, "0.png"), original.get("0.png"));
});

test("losing live profile demand cancels bootstrap and leaves explicit base refresh available", {
  timeout: 3000,
}, async () => {
  const pack = makePack();
  const root = temp.fresh();
  const started = deferred();
  let starts = 0;
  const cache = createBoardArtCache({
    cacheBase: root,
    transport: {
      origin,
      async index(signal) {
        if (++starts > 1)
          return {
            ...pack,
            async asset(path) {
              const bytes = pack.assets.get(path);
              return bytes ? { status: 200, bytes } : { status: 404 };
            },
          };
        return new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          started.resolve();
        });
      },
    },
  });
  const controller = new AbortController();
  const cancelled = assert.rejects(cache.profiles(controller.signal), { name: "AbortError" });
  await started.promise;
  controller.abort();
  assert.equal((await cache.index())?.revision, pack.index.revision);
  await cancelled;
  assert.deepEqual(await cache.profiles(new AbortController().signal), ["a"]);
  assert.equal(starts, 2);
});
