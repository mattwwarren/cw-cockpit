import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { appearanceProblems, cleanAppearance, readAppearance } from "../appearance.mjs";
import { validateConfigText } from "../config-editor.mjs";
import { fontStack, termSize } from "../public/lib/appearance.js";
import { appearanceText, hydrate, setAppearance, toDocument } from "../public/lib/config-doc.js";
import { hintsFrom } from "../public/lib/config-hints.js";
import { placeProblems } from "../public/lib/config-problems.js";

const tmp = mkdtempSync(join(tmpdir(), "appearance-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const config = (/** @type {unknown} */ appearance) =>
  JSON.stringify({ root: "~/workspace", default: "c", launchers: [{ id: "c", command: ["claude"] }], appearance });

test("cleanAppearance keeps a plain font name and a size in range, and drops anything else", () => {
  assert.deepEqual(cleanAppearance({ fontFamily: " JetBrains Mono ", fontSize: 18 }), {
    fontFamily: "JetBrains Mono",
    fontSize: 18,
  });
  for (const fontFamily of ['Evil"; } body { color: red', "a;b", "", 3, "x".repeat(70)])
    assert.equal(cleanAppearance({ fontFamily }).fontFamily, null, JSON.stringify(fontFamily));
  for (const fontSize of [9, 29, 15.5, "15", null]) assert.equal(cleanAppearance({ fontSize }).fontSize, null);
  assert.deepEqual(cleanAppearance(undefined), { fontFamily: null, fontSize: null });
});

test("readAppearance reads the config file's block, and nothing from a missing or broken file", async () => {
  const file = join(tmp, "config.json");
  writeFileSync(file, config({ fontFamily: "Fira Code", fontSize: 16 }));
  assert.deepEqual(await readAppearance(file), { fontFamily: "Fira Code", fontSize: 16 });
  writeFileSync(file, "{ nope");
  assert.deepEqual(await readAppearance(file), { fontFamily: null, fontSize: null });
  assert.deepEqual(await readAppearance(join(tmp, "missing.json")), { fontFamily: null, fontSize: null });
});

test("the config validator explains a bad appearance and accepts a good one", async () => {
  assert.deepEqual(appearanceProblems(undefined), []);
  assert.deepEqual((await validateConfigText(config({ fontFamily: "Fira Code", fontSize: 16 }))).problems, []);
  const bad = await validateConfigText(config({ fontFamily: "a;b", fontSize: 99, colour: "red" }));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems, [
    'appearance: unknown key "colour" (expected fontFamily, fontSize)',
    "appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
    "appearance.fontSize: a whole number of pixels from 10 to 28",
  ]);
  assert.deepEqual(appearanceProblems("big"), ["appearance: must be an object with fontFamily and fontSize"]);
});

test("the page's tokens: the configured family first, the bundled stack behind it", () => {
  const token = ' "Monaspace Neon", ui-monospace, "DejaVu Sans Mono", monospace ';
  assert.equal(
    fontStack("Fira Code", token),
    '"Fira Code", "Monaspace Neon", ui-monospace, "DejaVu Sans Mono", monospace',
  );
  assert.equal(fontStack(null, token), null);
  assert.equal(termSize(18), "18px");
  assert.equal(termSize(null), null);
});

test("the editor sets and clears appearance values, and drops an emptied block from the file", () => {
  const { doc } = hydrate(JSON.parse(config(undefined)), "launchers");
  setAppearance(doc, "fontFamily", "  Fira Code ");
  setAppearance(doc, "fontSize", "16");
  assert.equal(appearanceText(doc, "fontFamily"), "Fira Code");
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontFamily: "Fira Code", fontSize: 16 });
  setAppearance(doc, "fontSize", "16px");
  assert.deepEqual(
    toDocument(doc, "launchers").appearance,
    { fontFamily: "Fira Code", fontSize: "16px" },
    "kept as typed, for the validator",
  );
  setAppearance(doc, "fontFamily", "");
  setAppearance(doc, "fontSize", " ");
  assert.equal("appearance" in toDocument(doc, "launchers"), false);
});

test("appearance problems land on their fields, and the hints come from the schema", async () => {
  const { doc } = hydrate(JSON.parse(config({ fontSize: 99 })), "launchers");
  const placed = placeProblems(["appearance.fontSize: a whole number of pixels from 10 to 28"], doc, "launchers");
  assert.deepEqual(Object.keys(placed.general), ["appearance.fontSize"]);
  const { readFileSync } = await import("node:fs");
  const schema = JSON.parse(readFileSync(new URL("../config.schema.json", import.meta.url), "utf8"));
  const hints = hintsFrom(schema, "launchers");
  assert.match(hints.font, /installed name/);
  assert.match(hints.fontSize, /10 to 28/);
});
