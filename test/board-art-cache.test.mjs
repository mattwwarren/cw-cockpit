import assert from "node:assert/strict";
import fs, { appendFile, readFile, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { basename, join } from "node:path";
import { test } from "node:test";
import { createBoardArtCache } from "../board-art-cache.mjs";
import { computeRevision, sha256 } from "../board-art-contract.mjs";
import { makePack, makePng } from "./board-art-fixtures.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();
const origin = "https://art.example";

/** @param {import('node:test').TestContext} t @param {typeof fs.open} replacement */
function mockOpen(t, replacement) {
  const method = t.mock.method(fs, "open", replacement);
  syncBuiltinESMExports();
  t.after(() => {
    method.mock.restore();
    syncBuiltinESMExports();
  });
}

/** @template T @returns {{promise:Promise<T>,resolve:(value?:T)=>void}} */
function deferred() {
  /** @type {(value?:T)=>void} */ let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve: (value) => resolve(value) };
}
function transport(pack, calls = { index: 0, asset: 0 }, transportOrigin = origin) {
  return {
    origin: transportOrigin,
    async index() {
      calls.index++;
      return {
        ...pack,
        async asset(path) {
          calls.asset++;
          const bytes = pack.assets.get(path);
          return bytes ? { status: 200, bytes } : { status: 404 };
        },
      };
    },
  };
}

test("disabled origins and read-before-index do no cache work", async () => {
  let calls = 0;
  const disabled = createBoardArtCache({
    transport: {
      origin: null,
      async index() {
        calls++;
        throw new Error("disabled transport called");
      },
    },
    cacheBase: temp.fresh(),
  });
  assert.equal(await disabled.index(), null);
  assert.equal(await disabled.read("r", "manifest.json"), null);
  const pack = makePack();
  const cache = createBoardArtCache({
    transport: {
      ...transport(pack),
      async index() {
        calls++;
        throw new Error("read should not fetch");
      },
    },
    cacheBase: temp.fresh(),
  });
  assert.equal(await cache.read(pack.index.revision, "manifest.json"), null);
  assert.equal(calls, 0);
});

test("coalesces cold refresh, returns defensive index and reads verified files", async () => {
  const pack = makePack();
  const root = temp.fresh();
  const calls = { index: 0, asset: 0 };
  const gate = deferred();
  const entered = deferred();
  const tx = transport(pack, calls);
  tx.index = async () => {
    calls.index++;
    entered.resolve();
    await gate.promise;
    return {
      ...pack,
      async asset(path) {
        calls.asset++;
        return { status: 200, bytes: pack.assets.get(path) };
      },
    };
  };
  const cache = createBoardArtCache({ transport: tx, cacheBase: root });
  const a = cache.index();
  const b = cache.index();
  await entered.promise;
  assert.equal(calls.index, 1);
  gate.resolve();
  const [index, same] = await Promise.all([a, b]);
  assert.deepEqual(index, pack.index);
  assert.deepEqual(same, pack.index);
  index.files.length = 0;
  assert.deepEqual(await cache.read(pack.index.revision, "manifest.json"), pack.assets.get("manifest.json"));
  assert.equal(await cache.read("wrong", "manifest.json"), null);
  assert.equal(await cache.read(pack.index.revision, "../manifest.json"), null);
});

test("refresh publishes each new blob before requesting the next and leaves verified blobs in place", async () => {
  const pack = makePack();
  const root = temp.fresh();
  const dir = join(root, "cw-cockpit", "board-art", sha256(Buffer.from(origin)));
  const manifest = pack.index.files.find((file) => file.path === "manifest.json");
  const sprite = pack.index.files.find((file) => file.path === "a/0.png");
  const manifestPath = join(dir, manifest.sha256);
  await fs.mkdir(dir, { recursive: true });
  await writeFile(manifestPath, pack.assets.get(manifest.path));
  const { ino } = await fs.stat(manifestPath);

  const requested = [];
  const cache = createBoardArtCache({
    cacheBase: root,
    transport: {
      origin,
      async index() {
        return {
          ...pack,
          index: { ...pack.index, schema: /** @type {const} */ (1) },
          async asset(path) {
            requested.push(path);
            if (path === "a/metadata.json") {
              assert.deepEqual(await readFile(join(dir, sprite.sha256)), pack.assets.get(sprite.path));
              await assert.rejects(readFile(join(dir, "index.json")), { code: "ENOENT" });
            }
            return { status: 200, bytes: pack.assets.get(path) };
          },
        };
      },
    },
  });
  assert.deepEqual(await cache.index(), pack.index);
  assert.deepEqual(requested, [sprite.path, "a/metadata.json", "background.png"]);
  assert.equal((await fs.stat(manifestPath)).ino, ino);
});

test("an interrupted index write leaves an unsafe parent alone and retries with a fresh sibling", async (t) => {
  const oldPack = makePack();
  const root = temp.fresh();
  const dir = join(root, "cw-cockpit", "board-art", sha256(Buffer.from(origin)));
  const indexPath = join(dir, "index.json");
  const first = createBoardArtCache({ transport: transport(oldPack), cacheBase: root });
  assert.deepEqual(await first.index(), oldPack.index);

  const pack = makePack();
  const bytes = makePng({ width: 2 });
  pack.assets.set("a/0.png", bytes);
  const files = pack.index.files.map((file) =>
    file.path === "a/0.png" ? { ...file, bytes: bytes.length, sha256: sha256(bytes) } : file,
  );
  const index = { ...pack.index, files, revision: computeRevision(files) };
  const open = fs.open;
  // Simulate a transient disk miss so this instance awaits the failed refresh.
  mockOpen(t, async (path, flags, mode) => {
    if (path === indexPath) throw new Error("index unavailable during initial load");
    return open(path, flags, mode);
  });

  const savedDir = join(root, "saved");
  const otherDir = join(root, "other");
  await fs.mkdir(otherDir);
  const rename = fs.rename;
  const indexSiblings = [];
  const mocked = t.mock.method(fs, "rename", async (from, to) => {
    if (to === indexPath) {
      indexSiblings.push(basename(String(from)));
      if (indexSiblings.length === 1) {
        await rename(dir, savedDir);
        await writeFile(join(otherDir, indexSiblings[0]), "keep");
        await fs.symlink(otherDir, dir);
        throw new Error("interrupted index rename");
      }
    }
    await rename(from, to);
  });
  syncBuiltinESMExports();
  t.after(() => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  });

  const cache = createBoardArtCache({
    transport: transport({ ...pack, index, indexBytes: Buffer.from(JSON.stringify(index)) }),
    cacheBase: root,
  });
  assert.equal(await cache.index(), null);
  assert.equal(await readFile(join(otherDir, indexSiblings[0]), "utf8"), "keep");
  await fs.unlink(dir);
  await rename(savedDir, dir);
  assert.deepEqual(await readFile(indexPath), oldPack.indexBytes);
  assert.deepEqual(await first.read(oldPack.index.revision, "a/0.png"), oldPack.assets.get("a/0.png"));
  assert.deepEqual(await cache.index(), index);
  assert.equal(indexSiblings.length, 2);
  assert.notEqual(indexSiblings[0], indexSiblings[1]);
  assert.deepEqual(await cache.read(index.revision, "a/0.png"), bytes);
});

test("warm disk pack remains available offline; corrupt same-revision blob is repaired", async () => {
  const pack = makePack();
  const root = temp.fresh();
  const first = createBoardArtCache({ transport: transport(pack), cacheBase: root });
  assert.deepEqual(await first.index(), pack.index);
  const secondTx = {
    origin,
    async index() {
      throw new Error("offline");
    },
  };
  const second = createBoardArtCache({ transport: secondTx, cacheBase: root });
  assert.deepEqual(await second.index(), pack.index);
  const third = createBoardArtCache({ transport: transport(pack), cacheBase: root });
  const blob = join(
    root,
    "cw-cockpit",
    "board-art",
    (await import("../board-art-contract.mjs")).sha256(Buffer.from(origin)),
    pack.index.files.find((f) => f.path === "manifest.json").sha256,
  );
  await writeFile(blob, "corrupt");
  assert.deepEqual(await third.index(), pack.index);
  assert.deepEqual(await third.read(pack.index.revision, "manifest.json"), pack.assets.get("manifest.json"));
  assert.ok((await readFile(blob)).length > 7);
});

test("concurrent warm restart callers finish disk validation before refreshing", { timeout: 5000 }, async (t) => {
  const pack = makePack();
  const root = temp.fresh();
  const first = createBoardArtCache({ transport: transport(pack), cacheBase: root });
  assert.deepEqual(await first.index(), pack.index);

  const diskEntered = deferred();
  const diskGate = deferred();
  const networkEntered = deferred();
  const networkGate = deferred();
  t.after(() => {
    diskGate.resolve();
    networkGate.resolve();
  });
  const open = fs.open;
  const indexPath = join(root, "cw-cockpit", "board-art", sha256(Buffer.from(origin)), "index.json");
  let loads = 0;
  mockOpen(t, async (path, flags, mode) => {
    if (path === indexPath) {
      loads++;
      diskEntered.resolve();
      await diskGate.promise;
    }
    return open(path, flags, mode);
  });

  let refreshes = 0;
  const cache = createBoardArtCache({
    cacheBase: root,
    transport: {
      origin,
      async index() {
        refreshes++;
        networkEntered.resolve();
        await networkGate.promise;
        throw new Error("offline");
      },
    },
  });
  const a = cache.index();
  await diskEntered.promise;
  const b = cache.index();
  await Promise.resolve();
  assert.equal(refreshes, 0);
  diskGate.resolve();
  await networkEntered.promise;
  assert.deepEqual(await Promise.all([a, b]), [pack.index, pack.index]);
  assert.equal(loads, 1);
  assert.equal(refreshes, 1);
  assert.deepEqual(await cache.read(pack.index.revision, "manifest.json"), pack.assets.get("manifest.json"));
  networkGate.resolve();
});

test("a blob that grows during a read is a miss after a bounded probe", async (t) => {
  const pack = makePack();
  const root = temp.fresh();
  const cache = createBoardArtCache({ transport: transport(pack), cacheBase: root });
  assert.deepEqual(await cache.index(), pack.index);

  const manifest = pack.index.files.find((file) => file.path === "manifest.json");
  const blob = join(root, "cw-cockpit", "board-art", sha256(Buffer.from(origin)), manifest.sha256);
  const open = fs.open;
  let consumed = 0;
  mockOpen(t, async (path, flags, mode) => {
    const handle = await open(path, flags, mode);
    if (path === blob) {
      const read = handle.read.bind(handle);
      t.mock.method(handle, "read", async (buffer, offset, length, position) => {
        if (consumed === 0) await appendFile(blob, Buffer.alloc(32));
        assert.ok(position + length <= manifest.bytes + 1);
        const result = await read(buffer, offset, length, position);
        consumed += result.bytesRead;
        return result;
      });
    }
    return handle;
  });
  assert.equal(await cache.read(pack.index.revision, manifest.path), null);
  assert.equal(consumed, manifest.bytes + 1);
});

test("an index without a manifest is rejected before any asset request", async () => {
  const pack = makePack();
  const metadata = pack.index.files.find((file) => file.path === "a/metadata.json");
  pack.assets.delete("manifest.json");
  pack.assets.set("c/metadata.json", pack.assets.get(metadata.path));
  const files = pack.index.files.map((file) =>
    file.path === "manifest.json" ? { ...metadata, path: "c/metadata.json" } : file,
  );
  const index = { ...pack.index, files, revision: computeRevision(files) };
  const calls = { index: 0, asset: 0 };
  const cache = createBoardArtCache({
    cacheBase: temp.fresh(),
    transport: transport({ ...pack, index, indexBytes: Buffer.from(JSON.stringify(index)) }, calls),
  });
  assert.equal(await cache.index(), null);
  assert.deepEqual(calls, { index: 1, asset: 0 });
});

test("canonical origin storage is isolated and a version-loss retries one fresh index", async () => {
  const pack = makePack();
  const root = temp.fresh();
  const calls = { index: 0, asset: 0 };
  const tx = transport(pack, calls);
  const initial = tx.index.bind(tx);
  tx.index = async () => {
    calls.index++;
    if (calls.index === 1) {
      const response = await initial();
      return { ...response, asset: async () => ({ status: 410 }) };
    }
    return initial();
  };
  const first = createBoardArtCache({ transport: tx, cacheBase: root });
  assert.deepEqual(await first.index(), pack.index);
  assert.equal(calls.index, 4);
  const other = createBoardArtCache({
    transport: transport(pack, { index: 0, asset: 0 }, "https://other.example"),
    cacheBase: root,
  });
  assert.deepEqual(await other.index(), pack.index);
  assert.equal((await first.read(pack.index.revision, "manifest.json")) && true, true);
});

test("malformed pack and symlinked digest are treated as cache misses", async () => {
  const pack = makePack();
  const root = temp.fresh();
  const bad = createBoardArtCache({
    transport: {
      origin,
      async index() {
        return {
          index: /** @type {import('../board-art-contract.mjs').BoardIndex} */ (pack.index),
          indexBytes: Buffer.from("{"),
          async asset() {
            throw new Error("unused");
          },
        };
      },
    },
    cacheBase: root,
  });
  assert.equal(await bad.index(), null);

  const good = createBoardArtCache({ transport: transport(pack), cacheBase: root });
  assert.deepEqual(await good.index(), pack.index);
  const descriptor = pack.index.files.find((file) => file.path === "manifest.json");
  const digestPath = join(
    root,
    "cw-cockpit",
    "board-art",
    (await import("../board-art-contract.mjs")).sha256(Buffer.from(origin)),
    descriptor.sha256,
  );
  const { symlink, unlink } = await import("node:fs/promises");
  await unlink(digestPath);
  await symlink("/etc/passwd", digestPath);
  assert.equal(await good.read(pack.index.revision, "manifest.json"), null);
  await unlink(digestPath);
});
