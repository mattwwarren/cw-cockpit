import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { readAppearance } from "../appearance.mjs";
import { CONFIG_SCHEMA, validateConfigText } from "../config-editor.mjs";
import {
  APPEARANCE_KEYS,
  appearanceProblems,
  cleanAppearance,
  FONT_FAMILY_RE,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  fontStack,
  isTheme,
  THEMES,
  termSize,
} from "../public/lib/appearance.js";
import { hydrate, removeUnsupported, toDocument, unsupportedPaths } from "../public/lib/config-doc.js";
import { placeProblems } from "../public/lib/config-problems.js";
import { setSettingText, settingFields, settingText } from "../public/lib/config-schema.js";
import { createSessionRecords } from "../session-records.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

const FIELDS = settingFields(CONFIG_SCHEMA);
const appearanceField = (/** @type {string} */ key) => {
  const found = FIELDS.find((f) => f.path === `appearance.${key}`);
  assert.ok(found, `the schema has appearance.${key}`);
  return found;
};
const setAppearance = (/** @type {any} */ doc, /** @type {string} */ key, /** @type {string} */ text) =>
  setSettingText(doc, appearanceField(key), text);
const appearanceText = (/** @type {any} */ doc, /** @type {string} */ key) => settingText(doc, appearanceField(key));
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
  assert.deepEqual(props.theme.enum, [...THEMES]);
  assert.equal(props.theme.default, "system");
  assert.deepEqual(Object.keys(props).sort(), [...APPEARANCE_KEYS].sort());
});

test("cleanAppearance keeps a plain font name and a size in range, boundaries included, and drops the rest", () => {
  assert.deepEqual(cleanAppearance({ fontFamily: "JetBrains Mono", fontSize: 18 }), {
    fontFamily: "JetBrains Mono",
    fontSize: 18,
    theme: "system",
  });
  for (const fontSize of [FONT_SIZE_MIN, FONT_SIZE_MAX]) assert.equal(cleanAppearance({ fontSize }).fontSize, fontSize);
  for (const fontFamily of [...HOSTILE, 3, null]) assert.equal(cleanAppearance({ fontFamily }).fontFamily, null);
  for (const fontSize of [9, 29, 15.5, "15", null]) assert.equal(cleanAppearance({ fontSize }).fontSize, null);
  assert.deepEqual(cleanAppearance(undefined), { fontFamily: null, fontSize: null, theme: "system" });
});

test("the theme is system, light or dark; anything else is the default, never served", () => {
  assert.deepEqual([...THEMES], ["system", "light", "dark"]);
  for (const theme of THEMES) assert.equal(cleanAppearance({ theme }).theme, theme);
  for (const theme of ["Dark", "auto", "", " dark", 1, null, true, ["dark"]])
    assert.equal(cleanAppearance({ theme }).theme, "system", JSON.stringify(theme));
  assert.equal(isTheme("dark"), true);
  assert.equal(isTheme("purple"), false);
  assert.deepEqual(appearanceProblems({ theme: "dark" }), []);
  assert.deepEqual(appearanceProblems({ theme: "purple" }), ["appearance.theme: one of system, light, dark"]);
  assert.deepEqual(appearanceProblems({ theme: null }), ["appearance.theme: one of system, light, dark"]);
});

test("readAppearance serves only clean values and reports the rest; a broken file gives the defaults", async () => {
  const file = join(tmp, "config.json");
  writeFileSync(file, config({ fontFamily: "Fira Code", fontSize: 16 }));
  assert.deepEqual(await readAppearance(file), {
    appearance: { fontFamily: "Fira Code", fontSize: 16, theme: "system" },
    problems: [],
  });
  writeFileSync(file, config({ fontFamily: HOSTILE[0], fontSize: 99, theme: "<script>" }));
  const hostile = await readAppearance(file);
  assert.deepEqual(
    hostile.appearance,
    { fontFamily: null, fontSize: null, theme: "system" },
    "nothing hostile is served",
  );
  assert.equal(hostile.problems.length, 3);
  writeFileSync(file, config({ theme: "dark" }));
  assert.equal((await readAppearance(file)).appearance.theme, "dark");
  writeFileSync(file, "{ nope");
  assert.deepEqual(await readAppearance(file), {
    appearance: { fontFamily: null, fontSize: null, theme: "system" },
    problems: [],
  });
  assert.deepEqual((await readAppearance(join(tmp, "missing.json"))).problems, []);
});

test("the config validator explains a bad appearance and accepts good ones, boundaries included", async () => {
  assert.deepEqual(appearanceProblems(undefined), []);
  for (const fontSize of [FONT_SIZE_MIN, FONT_SIZE_MAX])
    assert.deepEqual((await validateConfigText(config({ fontFamily: "Fira Code", fontSize }))).problems, []);
  const bad = await validateConfigText(config({ fontFamily: 'x"y', fontSize: 99, colour: "red", theme: "neon" }));
  assert.equal(bad.ok, false);
  assert.deepEqual(bad.problems, [
    'appearance: unknown key "colour" (expected fontFamily, fontSize, theme)',
    "appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
    "appearance.fontSize: a whole number of pixels from 10 to 28",
    "appearance.theme: one of system, light, dark",
  ]);
  assert.equal((await validateConfigText(config({ fontFamily: null }))).ok, false, "null is not a name");
  for (const theme of THEMES) assert.deepEqual((await validateConfigText(config({ theme }))).problems, []);
  assert.deepEqual(appearanceProblems("big"), ["appearance: must be an object with fontFamily, fontSize and theme"]);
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
  const { doc } = hydrate({ ...JSON.parse(config(undefined)), $schema: "x" }, "launchers", CONFIG_SCHEMA);
  setAppearance(doc, "fontFamily", "  Fira Code ");
  setAppearance(doc, "fontSize", "16");
  assert.equal(appearanceText(doc, "fontFamily"), "Fira Code");
  const saved = toDocument(doc, "launchers");
  assert.deepEqual(saved.appearance, { fontFamily: "Fira Code", fontSize: 16 });
  setAppearance(doc, "theme", "dark");
  assert.equal(appearanceText(doc, "theme"), "dark");
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontFamily: "Fira Code", fontSize: 16, theme: "dark" });
  setAppearance(doc, "theme", "system");
  assert.deepEqual(
    toDocument(doc, "launchers").appearance,
    { fontFamily: "Fira Code", fontSize: 16 },
    "choosing System (the default) removes it",
  );
  assert.equal(saved.$schema, "x", "other settings are kept");
  setAppearance(doc, "fontSize", "16px");
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontFamily: "Fira Code", fontSize: "16px" }, "as typed");
  setAppearance(doc, "fontFamily", "");
  setAppearance(doc, "fontSize", " ");
  assert.equal("appearance" in toDocument(doc, "launchers"), false);
});

test("unknown appearance settings are offered for removal, not a dead end", () => {
  const { doc } = hydrate(JSON.parse(config({ fontSize: 16, colour: "red" })), "launchers", CONFIG_SCHEMA);
  assert.deepEqual(unsupportedPaths(doc, "launchers", FIELDS), ["appearance.colour"]);
  removeUnsupported(doc, "launchers", FIELDS);
  assert.deepEqual(toDocument(doc, "launchers").appearance, { fontSize: 16 });
  const { doc: notObject } = hydrate(JSON.parse(config("big")), "launchers", CONFIG_SCHEMA);
  assert.deepEqual(unsupportedPaths(notObject, "launchers", FIELDS), ["appearance"]);
  removeUnsupported(notObject, "launchers", FIELDS);
  assert.equal("appearance" in toDocument(notObject, "launchers"), false);
  // Typing a value instead replaces the bad one: the notice and the saved text agree.
  const { doc: typed } = hydrate(JSON.parse(config("big")), "launchers", CONFIG_SCHEMA);
  setAppearance(typed, "fontSize", "16");
  assert.deepEqual(unsupportedPaths(typed, "launchers", FIELDS), []);
  assert.deepEqual(toDocument(typed, "launchers").appearance, { fontSize: 16 });
});

test("appearance problems land on their own fields, with their message", () => {
  const { doc } = hydrate(JSON.parse(config({ fontFamily: "a;b", fontSize: 99 })), "launchers");
  const placed = placeProblems(
    [
      "appearance.fontFamily: use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
      "appearance.fontSize: a whole number of pixels from 10 to 28",
      "appearance.theme: one of system, light, dark",
    ],
    doc,
    "launchers",
    FIELDS.map((f) => f.path),
  );
  assert.deepEqual(Object.keys(placed.general).sort(), [
    "appearance.fontFamily",
    "appearance.fontSize",
    "appearance.theme",
  ]);
  assert.deepEqual(placed.general["appearance.theme"], ["One of system, light, dark"]);
  assert.deepEqual(placed.general["appearance.fontFamily"], [
    "Use the font's plain name: letters, digits, spaces, “.”, “_” and “-”",
  ]);
  assert.deepEqual(placed.general["appearance.fontSize"], ["A whole number of pixels from 10 to 28"]);
});

test("the editor's hints and labels are the schema's own", () => {
  assert.match(appearanceField("fontFamily").description, /installed name/);
  assert.match(appearanceField("fontSize").description, /10 to 28/);
  assert.match(appearanceField("theme").description, /operating system/);
  assert.deepEqual(
    ["theme", "fontFamily", "fontSize"].map((k) => appearanceField(k).title),
    ["Theme", "Font", "Terminal text size"],
  );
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
      listPanes: async () => "",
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
  assert.deepEqual(sent[0].appearance, { fontFamily: null, fontSize: null, theme: "system" });
  assert.equal(
    sent[0].warnings.filter((/** @type {string} */ w) => w.startsWith("appearance.")).length,
    2,
    "both dropped values are reported",
  );
});
