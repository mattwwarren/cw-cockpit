import { createServer } from "node:http";
import { deflateSync } from "node:zlib";
import { computeRevision, sha256 } from "../board-art-contract.mjs";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let bit = 0; bit < 8; bit++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, checksum]);
}

export function makePng({ width = 1, height = 1, background = false, filter = 0, splitIdat = false } = {}) {
  const channels = background ? 3 : 4;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = background ? 2 : 6;
  const row = Buffer.alloc(1 + width * channels);
  row[0] = filter;
  const image = Buffer.alloc(row.length * height);
  for (let y = 0; y < height; y++) row.copy(image, y * row.length);
  const compressed = deflateSync(image);
  const dataChunks = splitIdat
    ? [
        chunk("IDAT", compressed.subarray(0, Math.ceil(compressed.length / 2))),
        chunk("IDAT", compressed.subarray(Math.ceil(compressed.length / 2))),
      ]
    : [chunk("IDAT", compressed)];
  return Buffer.concat([SIGNATURE, chunk("IHDR", header), ...dataChunks, chunk("IEND", Buffer.alloc(0))]);
}

/** @template T @returns {{promise:Promise<T>,resolve:(value?:T)=>void}} */
export function deferred() {
  /** @type {(value?:T)=>void} */ let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve: (value) => resolve(value) };
}
export function makeLiveFamily() {
  const gaits = ["rookie", "champion", "ultimate", "mega"].map((stage) => [
    stage,
    { gait_key: "biped", gait: "fixture hover" },
  ]);
  const metadata = {
    generator_version: "fixture",
    render_profile: "board",
    stage_gaits: Object.fromEntries(gaits),
    size_multiplier: 1,
  };
  const assets = new Map([["metadata.json", Buffer.from(JSON.stringify(metadata))]]);
  for (let tier = 0; tier < 4; tier++) assets.set(`${tier}.png`, makePng({ width: tier + 1 }));
  return assets;
}

export function makePack() {
  const manifest = Buffer.from(
    `${JSON.stringify({
      name: "Fixture Pack",
      tiers: 4,
      tier_names: ["rookie", "champion", "ultimate", "mega"],
      background: "background.png",
      default_families: ["a"],
    })}\n`,
  );
  const assets = new Map([
    ["background.png", makePng({ width: 640, height: 360, background: true })],
    ["manifest.json", manifest],
    ["a/metadata.json", Buffer.from("{}\n")],
    ...[0, 1, 2, 3].map((stage) => /** @type {[string,Buffer]} */ ([`a/${stage}.png`, makePng()])),
  ]);
  const files = [...assets]
    .map(([path, bytes]) => ({ path, bytes: bytes.length, sha256: sha256(bytes) }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const index = { schema: /** @type {const} */ (1), revision: computeRevision(files), files };
  return { index, indexBytes: Buffer.from(JSON.stringify(index)), assets };
}

/** Start a counted loopback Home fixture, optionally holding replies.
 * @param {{pack?:ReturnType<typeof makePack>,status?:number,holdIndex?:boolean,holdMint?:boolean,mintStatus?:(alias:string)=>number}} [options]
 */
export async function startHomeFixture({
  pack = makePack(),
  status = 200,
  holdIndex = false,
  holdMint = false,
  mintStatus = () => 202,
} = {}) {
  const counts = { index: 0, assets: 0 };
  /** @type {string[]} */ const liveRequests = [];
  const mintGate = deferred();
  const family = makeLiveFamily();
  /** @type {(() => void) | undefined} */
  let heldReply;
  const releaseIndex = () => {
    heldReply?.();
    heldReply = undefined;
  };
  const server = createServer((req, res) => {
    if (req.url === "/v1/board/index.json") {
      counts.index++;
      const sendIndex = () => {
        if (status !== 200) return res.writeHead(status).end();
        return res.writeHead(200, { "content-type": "application/json" }).end(pack.indexBytes);
      };
      if (holdIndex && counts.index === 1) {
        heldReply = sendIndex;
        res.once("close", () => {
          heldReply = undefined;
        });
        return;
      }
      return sendIndex();
    }
    const target = req.url ?? "";
    const mint = /^\/mint\/([a-f0-9]{16})\?profile=[A-Za-z0-9_-]+$/.exec(target);
    if (mint && req.method === "POST") {
      liveRequests.push(target);
      const reply = () => res.writeHead(mintStatus(mint[1])).end();
      if (holdMint) void mintGate.promise.then(reply);
      else reply();
      return;
    }
    const live = /^\/family\/[a-f0-9]{16}\/(status|metadata\.json|[0-3]\.png)$/.exec(target);
    if (live && req.method === "GET") {
      liveRequests.push(target);
      if (live[1] === "status")
        return res.writeHead(200, { "content-type": "application/json" }).end('{"state":"ready","reason":null}');
      return res
        .writeHead(200, {
          "content-type": live[1].endsWith(".json") ? "application/json" : "image/png",
        })
        .end(family.get(live[1]));
    }
    counts.assets++;
    const prefix = `/v1/board/${pack.index.revision}/`;
    if (!req.url?.startsWith(prefix)) return res.writeHead(404).end();
    const path = req.url.slice(prefix.length);
    const bytes = pack.assets.get(path);
    return bytes
      ? res.writeHead(200, { "content-type": path.endsWith(".json") ? "application/json" : "image/png" }).end(bytes)
      : res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fixture failed to bind TCP address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    counts,
    liveRequests,
    releaseMint: () => mintGate.resolve(),
    get indexHeld() {
      return heldReply !== undefined;
    },
    releaseIndex,
    close: () => {
      releaseIndex();
      mintGate.resolve();
      if (!server.listening) return Promise.resolve();
      return new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve(undefined))));
    },
  };
}
