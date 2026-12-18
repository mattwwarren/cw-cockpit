import { crc32, deflateSync } from "node:zlib";
import { computeRevision, sha256 } from "../../board-art-contract.mjs";
import { FORMS } from "../../public/lib/board/idle.js";
import { makePack, makePng } from "../board-art-fixtures.mjs";

function visibleSprite(form, family) {
  const edge = 16;
  const png = makePng({ width: edge, height: edge });
  const stride = edge * 4 + 1;
  const pixels = Buffer.alloc(edge * stride);
  for (let y = 1; y < edge - 1; y++) {
    for (let x = 1; x < edge - 1; x++) {
      if ((x - 7) ** 2 + (y - 8) ** 2 > 52) continue;
      const offset = y * stride + 1 + x * 4;
      const eye = y === 6 && (x === 5 || x === 10);
      pixels.set(eye ? [10, 15, 20, 255] : [230 - form * 32, 85 + family * 110, 65 + form * 32, 255], offset);
    }
  }
  const data = deflateSync(pixels);
  const chunk = Buffer.alloc(data.length + 12);
  chunk.writeUInt32BE(data.length);
  chunk.write("IDAT", 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + data.length)), 8 + data.length);
  return Buffer.concat([png.subarray(0, 33), chunk, png.subarray(-12)]);
}

export function renderArtPack() {
  const { assets } = makePack();
  const families = ["a", "b"];
  const manifest = JSON.parse(assets.get("manifest.json").toString());
  manifest.default_families = families;
  assets.set("manifest.json", Buffer.from(JSON.stringify(manifest)));
  for (const [index, family] of families.entries()) {
    assets.set(
      `${family}/metadata.json`,
      Buffer.from(
        JSON.stringify({
          size_multiplier: index === 0 ? 0.75 : 1.25,
          stage_gaits: Object.fromEntries(FORMS.map((form) => [form, { gait_key: "biped", gait: "Biped" }])),
        }),
      ),
    );
    for (const [form] of FORMS.entries()) assets.set(`${family}/${form}.png`, visibleSprite(form, index));
  }
  const files = [...assets.keys()].sort().map((path) => {
    const bytes = assets.get(path);
    return { path, bytes: bytes.length, sha256: sha256(bytes) };
  });
  const index = { schema: /** @type {const} */ (1), revision: computeRevision(files), files };
  return { assets, index, indexBytes: Buffer.from(JSON.stringify(index)) };
}
