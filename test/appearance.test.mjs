import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readAppearance } from "../appearance.mjs";
import { CONFIG_SCHEMA, validateConfigText } from "../config-editor.mjs";
import {
  appearanceProblems,
  cleanAppearance,
  FONT_FAMILY_RE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontStack,
  termSize,
} from "../public/lib/appearance.js";
import {
  appearanceText,
  hydrate,
  removeUnsupported,
  setAppearance,
  toDocument,
  unsupportedPaths,
} from "../public/lib/config-doc.js";
import { hintsFrom } from "../public/lib/config-hints.js";
import { placeProblems } from "../public/lib/config-problems.js";
import { createSessionRecords } from "../session-records.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

const tmp = mkdtempSync(join(tmpdir(), "appearance-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const config = (/** @type {unknown} */ appearance) =>
  JSON.stringify({ root: "~/workspace", default: "c", launchers: [{ id: "c", command: ["claude"] }], appearance });
const HOSTILE = ['Evil"; } body { display: none', "a;b", "x\\", "{x}", "", " Fira", "x".repeat(70)];

test("the schema states the same rules the code enforces", () => {
  const props = /** @type {any} */ (CONFIG_SCHEMA).properties.appearance.properties;
  assert.equal(props.fontFamily.pattern, FONT_FAMILY_RE.source);
  assert.equal(props.fontSize.minimum, FONT_SIZE_MIN);
  assert.equal(props.fontSize.maximum, FONT_SIZE_MAX);
});

test("cleanAppearance keeps a plain font name and a size in range, boundaries included, and drops the rest", () => {
  assert.deepEqual(cleanAppearance({ fontFamily: "JetBrains Mono", fontSize: 18 }), {
    fontFamily: "JetBrains Mono",
    fontSize: 18,
  });
  for (const fontSize of [FONT_SIZE_MIN, FONT_SIZE_MAX]) assert.equal(cleanAppearance({ fontSize }).fontSize, fontSize);
  for (const fontFamily of [...HOSTILE, 3, null]) assert.equal(cleanAppearance({ fontFamily }).fontFamily, null);
  for (const fontSize of [9, 29, 15.5, "15", null]) assert.equal(cleanAppearance({ fontSize }).fontSize, null);
  assert.deepEqual(cleanAppearance(undefined), { fontFamily: null, fontSize: null });
});

test("readAppearance serves only clean values and reports the rest; a broken file gives the defaults", async () => {
  const file = join(tmp, "config.json");
  writeFileSync(file, config({ fontFamily: "Fira Code", fontSize: 16 }));
  assert.deepEqual(await readAppearance(file), { appearance: { fontFamily: "Fira Code", fontSize: 16 }, problems: [] });
  writeFileSync(file, config({ fontFamily: HOSTILE[0], fontSize: 99 }));
  const hostile = await readAppearance(file);
  assert.deepEqual(hostile.appearance, { fontFamily: null, fontSize: null }, "nothing hostile is served");
  assert.equal(hostile.problems.length, 2);
  writeFileSync(file, "{ nope");
  assert.deepEqual(await readAppearance(file), { appearance: { fontFamily: null, fontSize: null }, problems: [] });
  assert.deepEqual((await readAppearance(join(tmp, "missing.json"))).problems, []);
});

test("the config validator explains a bad appearance and accepts good ones, boundaries included", async () => {
  assert.deepEqual(appearanceProblems(undefined), []);
  for (const fontSize of [FONT_SIZE_MIN, FONT_SIZE_MAX])
    assert.deepEqual((await validateConfigText(config({ fontFamily: "Fira Code", fontSize }))).problems, []);
  const bad = await validateConfigText(config({ fontFamily: 'x"y', fontSize: 99, colour: "red" }));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems, [
    'appearance: unknown key "colour" (expected fontFamily, fontSize)',
    "appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
    "appearance.fontSize: a whole number of pixels from 10 to 28",
  ]);
  assert.equal((await validateConfigText(config({ fontFamily: null }))).ok, false, "null is not a name");
  assert.deepEqual(appearanceProblems("big"), ["appearance: must be an object with fontFamily and fontSize"]);
});

test("the page's values: the configured family first, then the token; never a hostile one", () => {
  const token = ' "Monaspace Neon", ui-monospace, monospace ';
  assert.equal(fontStack("Fira Code", token), '"Fira Code", "Monaspace Neon", ui-monospace, monospace');
  assert.equal(fontStack("Fira Code", "  "), '"Fira Code"', "a blank token leaves no trailing comma");
  for (const family of HOSTILE) assert.equal(fontStack(family, token), null, JSON.stringify(family));
  assert.equal(fontStack(null, token), null);
  assert.equal(termSize(18), "18px");
  assert.equal(termSize(99), null);
  assert.equal(termSize(null), null);
});

test("the editor sets and clears appearance values, keeps other settings, and drops an emptied block", () => {
  const { doc } = hydrate({ ...JSON.parse(config(undefined)), $schema: "x" }, "launchers");
  setAppearance(doc, "fontFamily", "  Fira Code ");
  setAppearance(doc, "fontSize", "16");
  assert.equal(appearanceText(doc, "fontFamily"), "Fira Code");
  const saved = toDocument(doc, "launchers");
  assert.deepEqual(saved.appearance, { fontFamily: "Fira Code", fontSize: 16 });
  assert.equal(saved.$schema, "x", "other settings are kept");
  setAppearance(doc, "fontSize", "16px");
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontFamily: "Fira Code", fontSize: "16px" }, "as typed");
  setAppearance(doc, "fontFamily", "");
  setAppearance(doc, "fontSize", " ");
  assert.equal("appearance" in toDocument(doc, "launchers"), false);
});

test("unknown appearance settings are offered for removal, not a dead end", () => {
  const { doc } = hydrate(JSON.parse(config({ fontSize: 16, colour: "red" })), "launchers");
  assert.deepEqual(unsupportedPaths(doc, "launchers"), ["appearance.colour"]);
  removeUnsupported(doc, "launchers");
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontSize: 16 });
  const { doc: notObject } = hydrate(JSON.parse(config("big")), "launchers");
  assert.deepEqual(unsupportedPaths(notObject, "launchers"), ["appearance"]);
  removeUnsupported(notObject, "launchers");
  assert.equal("appearance" in toDocument(notObject, "launchers"), false);
  // Typing a value instead replaces the bad one: the notice and the saved text agree.
  const { doc: typed } = hydrate(JSON.parse(config("big")), "launchers");
  setAppearance(typed, "fontSize", "16");
  assert.deepEqual(unsupportedPaths(typed, "launchers"), []);
  assert.deepEqual(toDocument(typed, "launchers").appearance, { fontSize: 16 });
});

test("appearance problems land on their own fields, with their message", () => {
  const { doc } = hydrate(JSON.parse(config({ fontFamily: "a;b", fontSize: 99 })), "launchers");
  const placed = placeProblems(
    [
      "appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
      "appearance.fontSize: a whole number of pixels from 10 to 28",
    ],
    doc,
    "launchers",
  );
  assert.deepEqual(Object.keys(placed.general).sort(), ["appearance.fontFamily", "appearance.fontSize"]);
  assert.deepEqual(placed.general["appearance.fontFamily"], [
    "Use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
  ]);
  assert.deepEqual(placed.general["appearance.fontSize"], ["A whole number of pixels from 10 to 28"]);
});

test("the hints come from the schema", () => {
  const schema = JSON.parse(readFileSync(new URL("../config.schema.json", import.meta.url), "utf8"));
  const hints = hintsFrom(schema, "launchers");
  assert.match(hints.fontFamily, /installed name/);
  assert.match(hints.fontSize, /10 to 28/);
});

test("/api/launchers serves only a clean appearance, and reports what was dropped", async () => {
  const hostile = join(tmp, "config-hostile.json");
  writeFileSync(
    hostile,
    JSON.stringify({
      root: tmp,
      default: "claude",
      launchers: [{ id: "claude", label: "Claude", command: ["claude"] }],
      appearance: { fontFamily: 'Evil"; } body { display: none', fontSize: 99 },
    }),
  );
  /** @type {any[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath: hostile,
    tmux: {
      list: async () => [],
      launch: async () => ({ name: "", label: "" }),
      kill: async () => {},
      exec: async () => ({ stdout: "" }),
    },
    records: createSessionRecords({ file: null }),
    claudeSessions: null,
    shellAccess: true,
    readJson: async () => ({}),
    requireSameOriginJsonPost: () => {},
    requireShellAccess: () => {},
    sendJson: (_res, _status, body) => sent.push(body),
  });
  await api.launchers(/** @type {any} */ ({}), /** @type {any} */ ({}));
  assert.deepEqual(sent[0].appearance, { fontFamily: null, fontSize: null });
  assert.equal(
    sent[0].warnings.filter((/** @type {string} */ w) => w.startsWith("appearance.")).length,
    2,
    "both dropped values are reported",
  );
});
