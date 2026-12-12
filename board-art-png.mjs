import { crc32, inflate } from "node:zlib";
import { MAX_PIXELS, MAX_PNG_BYTES } from "./board-art-contract.mjs";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** Validate the narrow v1 image format, with bounded asynchronous inflation. */
/** @param {Buffer} bytes @param {'background'|'sprite'} kind @param {{used:number}} [pixelBudget] */
export function validatePng(bytes, kind, pixelBudget = { used: 0 }) {
  if (
    !Buffer.isBuffer(bytes) ||
    bytes.length < 45 ||
    bytes.length > MAX_PNG_BYTES ||
    !bytes.subarray(0, 8).equals(SIGNATURE)
  )
    return Promise.reject(new Error("invalid PNG signature or size"));
  try {
    if (!Number.isSafeInteger(pixelBudget.used) || pixelBudget.used < 0) throw new Error("invalid pixel budget");
    let offset = 8;
    let width = 0;
    let height = 0;
    let channels = 0;
    let state = 0;
    let sawIdat = false;
    let closedIdat = false;
    /** @type {Buffer[]} */
    const idat = [];
    while (offset < bytes.length) {
      if (offset + 12 > bytes.length) throw new Error("truncated PNG chunk");
      const length = bytes.readUInt32BE(offset);
      if (length > bytes.length - offset - 12) throw new Error("PNG chunk bounds");
      const typeBytes = bytes.subarray(offset + 4, offset + 8);
      if (![...typeBytes].every((byte) => (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122)))
        throw new Error("invalid PNG chunk type");
      const type = typeBytes.toString("ascii");
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      const checksum = bytes.readUInt32BE(dataEnd);
      if (crc32(bytes.subarray(offset + 4, dataEnd)) !== checksum) throw new Error("PNG CRC mismatch");
      offset = dataEnd + 4;
      if (state === 0) {
        if (type !== "IHDR" || length !== 13) throw new Error("PNG must start with IHDR");
        width = bytes.readUInt32BE(dataStart);
        height = bytes.readUInt32BE(dataStart + 4);
        const bitDepth = bytes[dataStart + 8];
        const colorType = bytes[dataStart + 9];
        if (
          !width ||
          !height ||
          bitDepth !== 8 ||
          bytes[dataStart + 10] !== 0 ||
          bytes[dataStart + 11] !== 0 ||
          bytes[dataStart + 12] !== 0
        )
          throw new Error("unsupported PNG header");
        channels = kind === "background" ? 3 : 4;
        if (
          (kind === "background" && (colorType !== 2 || width !== 640 || height !== 360)) ||
          (kind === "sprite" && (colorType !== 6 || width > 256 || height > 256))
        )
          throw new Error("PNG dimensions or color type");
        const pixels = width * height;
        if (!Number.isSafeInteger(pixels) || pixelBudget.used + pixels > MAX_PIXELS)
          throw new Error("PNG pixel budget");
        pixelBudget.used += pixels;
        state = 1;
      } else if (state === 1 && type === "IDAT" && !closedIdat) {
        sawIdat = true;
        idat.push(bytes.subarray(dataStart, dataEnd));
      } else if (state === 1 && type === "IEND" && length === 0 && sawIdat) {
        state = 2;
        if (offset !== bytes.length) throw new Error("trailing PNG data");
      } else if (state === 1 && sawIdat) {
        closedIdat = true;
        throw new Error("unsupported PNG chunk sequence");
      } else throw new Error("unsupported PNG chunk sequence");
    }
    if (state !== 2 || !sawIdat) throw new Error("incomplete PNG");
    const expected = height * (1 + width * channels);
    const compressed = Buffer.concat(idat);
    return new Promise((resolve, reject) => {
      inflate(compressed, { maxOutputLength: expected, info: true }, (error, value) => {
        if (error) return reject(new Error("invalid PNG stream"));
        const result = /** @type {{buffer:Buffer,engine:{bytesWritten:number}}} */ (/** @type {unknown} */ (value));
        if (result.engine.bytesWritten !== compressed.length) return reject(new Error("trailing compressed data"));
        if (result.buffer.length !== expected) return reject(new Error("invalid PNG scanline length"));
        const stride = width * channels;
        for (let row = 0; row < height; row++)
          if (result.buffer[row * (stride + 1)] > 4) return reject(new Error("invalid PNG filter"));
        resolve({ width, height, pixels: width * height });
      });
    });
  } catch (error) {
    return Promise.reject(error);
  }
}
