import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createBoardArtCache } from "../board-art-cache.mjs";
import { makePack } from "./board-art-fixtures.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();
const origin = "https://art.example";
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
