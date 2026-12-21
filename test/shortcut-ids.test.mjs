// public/lib/shortcut-ids.js is generated from SHORTCUTS and committed; these tests fail when it drifts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SHORTCUT_IDS } from "../public/lib/shortcut-ids.js";
import { SHORTCUTS } from "../public/lib/shortcuts.js";
import { renderShortcutIds } from "../scripts/lib/shortcut-ids.mjs";

const REGENERATE = "public/lib/shortcut-ids.js is stale: run `node scripts/generate-shortcut-ids.mjs`";
const committed = readFileSync(new URL("../public/lib/shortcut-ids.js", import.meta.url), "utf8");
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
