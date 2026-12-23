// public/lib/shortcut-ids.js and the id list in config.schema.json are generated from SHORTCUTS and
// committed; these tests fail when either drifts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { CONFIG_SCHEMA } from "../config-editor.mjs";
import { SHORTCUT_IDS } from "../public/lib/shortcut-ids.js";
import { SHORTCUTS } from "../public/lib/shortcuts.js";
import { renderSchemaIds, renderShortcutIds } from "../scripts/lib/shortcut-ids.mjs";

const REGENERATE = "public/lib/shortcut-ids.js is stale: run `node scripts/generate-shortcut-ids.mjs`";
const REGENERATE_SCHEMA = "config.schema.json is stale: run `node scripts/generate-shortcut-ids.mjs`";
const committed = readFileSync(new URL("../public/lib/shortcut-ids.js", import.meta.url), "utf8");
const schemaText = readFileSync(new URL("../config.schema.json", import.meta.url), "utf8");
const ids = SHORTCUTS.map((s) => s.id);

test("the generated list has every shortcut id, in registry order", () => {
  assert.deepEqual([...SHORTCUT_IDS], ids, REGENERATE);
  assert.ok(Object.isFrozen(SHORTCUT_IDS));
});

test("the committed file is exactly what the generator writes", () => {
  assert.equal(committed, renderShortcutIds(ids), REGENERATE);
});

test("a new shortcut id changes the generated file", () => {
  assert.notEqual(renderShortcutIds([...ids, "brand-new"]), committed);
  assert.match(renderShortcutIds([...ids, "brand-new"]), /^ {2}"brand-new",$/m);
});

test("the config schema allows exactly the registry's shortcut ids", () => {
  const { keybindings } = /** @type {any} */ (CONFIG_SCHEMA).properties;
  assert.deepEqual(keybindings?.propertyNames.enum, ids, REGENERATE_SCHEMA);
  assert.equal(schemaText, renderSchemaIds(schemaText, ids), REGENERATE_SCHEMA);
});

test("a new shortcut id changes only the id list in the schema", () => {
  const more = renderSchemaIds(schemaText, [...ids, "brand-new"]);
  assert.match(more, /^ {10}"brand-new"$/m);
  const expected = JSON.parse(schemaText);
  expected.properties.keybindings.propertyNames.enum.push("brand-new");
  assert.deepEqual(JSON.parse(more), expected);
});

test("a schema without the keybindings id list is refused, not silently left alone", () => {
  assert.throws(() => renderSchemaIds('{ "properties": {} }', ids), /keybindings/);
});
