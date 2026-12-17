import assert from "node:assert/strict";
import { test } from "node:test";
import {
  computeRevision,
  parseIndexBytes,
  parseJsonBytes,
  sha256,
  validateIndex,
  validateIndexedManifest,
  validateManifest,
  validateSidecar,
  verifyBytes,
} from "../board-art-contract.mjs";
import { validatePng } from "../board-art-png.mjs";
import { FORMS } from "../public/lib/board/idle.js";
import { makePng } from "./board-art-fixtures.mjs";

test("D-8 shared digest vector uses the specified exact bytes independently of completeness", () => {
  assert.equal(Buffer.byteLength("{}\n"), 3);
  assert.equal(Buffer.byteLength('{"tiers":4}\n'), 12);
  const files = [
    { path: "a/metadata.json", bytes: 3, sha256: "ca3d163bab055381827226140568f3bef7eaac187cebd76878e0b63e9e442356" },
    { path: "manifest.json", bytes: 12, sha256: "bf838046509c121501570da16ed422acd7a0eb6c2b6fde98e8a291d88d784ad8" },
  ];
  assert.equal(computeRevision(files), "22a63839b285b862301e20f975bb592f5869de0f4f52bf480510f6067cf585ac");
});

test("manifest and sidecar accept the declared projection and reject extra fields", () => {
  const families = validateManifest({
    name: "Test Pack",
    tiers: 4,
    tier_names: ["rookie", "champion", "ultimate", "mega"],
    background: "background.png",
    default_families: ["a"],
    palette: { bg: "#abcdef" },
  });
  assert.deepEqual(families, ["a"]);
  assert.throws(() => validateManifest({ name: "x", families: {} }));
  assert.equal(validateSidecar({}).size_multiplier, undefined);
  assert.throws(() => validateSidecar({ size_multiplier: 1.3 }));
  assert.throws(() => validateSidecar({ client_pin: "secret" }));
  assert.throws(() =>
    validateManifest({
      name: "Test",
      tiers: 4,
      tier_names: ["rookie", "champion", "ultimate", "mega"],
      background: "background.png",
      default_families: ["A", "a"],
    }),
  );
  assert.throws(() =>
    validateManifest({
      name: "Test",
      tiers: 4,
      tier_names: ["rookie", "champion", "ultimate", "mega"],
      background: "background.png",
      default_families: ["a"],
      palette: { unknown: "#000000" },
    }),
  );
});

test("sidecar gait keys share the idle vocabulary and ordered forms", () => {
  const keys = [
    "quadruped",
    "biped",
    "serpentine",
    "avian",
    "aquatic",
    "insectoid",
    "compact_dragon",
    "grub",
    "hatchling",
    "fry",
  ];
  const sidecar = (key) => ({
    stage_gaits: Object.fromEntries(FORMS.map((form) => [form, { gait_key: key, gait: key }])),
  });
  for (const key of keys) {
    const validated = validateSidecar(sidecar(key));
    assert.deepEqual(validated, sidecar(key));
  }
  for (const key of ["constructor", "__proto__", "unknown"]) assert.throws(() => validateSidecar(sidecar(key)));
  const manifest = (forms) => ({
    name: "Test",
    tiers: 4,
    tier_names: forms,
    background: "background.png",
    default_families: ["a"],
  });
  assert.deepEqual(validateManifest(manifest([...FORMS])), ["a"]);
  assert.throws(() => validateManifest(manifest([FORMS[1], FORMS[0], FORMS[2], FORMS[3]])));
});

test("index rejects invalid UTF-8 and untrusted revision mismatches", () => {
  assert.throws(() => parseJsonBytes(Buffer.from([0xff])));
  const files = [];
  const index = { schema: 1, revision: "0".repeat(64), files };
  assert.throws(() => validateIndex(index));
});

test("PNG v1 accepts the RGB background and RGBA sprite forms asynchronously", async () => {
  assert.deepEqual(await validatePng(makePng({ width: 640, height: 360, background: true }), "background"), {
    width: 640,
    height: 360,
    pixels: 230400,
  });
  assert.deepEqual(await validatePng(makePng(), "sprite"), { width: 1, height: 1, pixels: 1 });
});

test("PNG v1 accepts split IDAT chunks and every legal row filter", async () => {
  for (let filter = 0; filter <= 4; filter++) {
    assert.deepEqual(await validatePng(makePng({ filter, splitIdat: true }), "sprite"), {
      width: 1,
      height: 1,
      pixels: 1,
    });
  }
});

test("PNG v1 rejects malformed framing, checksums, and row filters", async () => {
  const valid = makePng();
  const badSignature = Buffer.from(valid);
  badSignature[0] = 0;
  await assert.rejects(validatePng(badSignature, "sprite"));
  const badCrc = Buffer.from(valid);
  badCrc[badCrc.length - 1] ^= 0xff;
  await assert.rejects(validatePng(badCrc, "sprite"));
  await assert.rejects(validatePng(valid.subarray(0, -2), "sprite"));
  await assert.rejects(validatePng(makePng({ filter: 5 }), "sprite"));
});

test("legacy sidecars preserve optional supplied values and reject bad supplied values", () => {
  const stage_gaits = Object.fromEntries(
    ["rookie", "champion", "ultimate", "mega"].map((stage) => [stage, { gait_key: "biped", gait: " padded gait " }]),
  );
  const sidecar = { stage_gaits, size_multiplier: 1.125 };
  assert.equal(validateSidecar(sidecar).size_multiplier, 1.125);
  assert.deepEqual(validateSidecar(sidecar).stage_gaits, stage_gaits);
  assert.throws(() => validateSidecar({ generator_version: "", size_multiplier: 1 }));
  assert.throws(() => validateSidecar({ stage_gaits: { rookie: {} } }));
});

test("verified manifest checks bytes and complete indexed membership", () => {
  const assets = ["background.png", "manifest.json", "a/metadata.json", "a/0.png", "a/1.png", "a/2.png", "a/3.png"];
  const bytes = Buffer.from(
    '{"name":"Pack","tiers":4,"tier_names":["rookie","champion","ultimate","mega"],"background":"background.png","default_families":["a"]}\n',
  );
  const files = assets
    .map((path) => ({
      path,
      bytes: path === "manifest.json" ? bytes.length : 1,
      sha256: path === "manifest.json" ? sha256(bytes) : "0".repeat(64),
    }))
    .sort((a, b) => a.path.localeCompare(b.path, "en"));
  const index = /** @type {const} */ ({ schema: 1, files, revision: computeRevision(files) });
  assert.deepEqual(validateIndexedManifest(bytes, index), ["a"]);
  assert.throws(() => verifyBytes(Buffer.from("bad"), files[1]));
  assert.deepEqual(parseIndexBytes(Buffer.from(JSON.stringify(index))), validateIndex(index));
});
