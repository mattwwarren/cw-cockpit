import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FALLBACK_HINTS, hintsFrom } from "../public/lib/config-hints.js";

const schemaFile = (/** @type {string} */ name) =>
  JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));

test("hints come from the schema descriptions the server sends", () => {
  const schema = schemaFile("config.schema.json");
  const hints = hintsFrom(schema, "launchers");
  assert.equal(hints.root, schema.properties.root.description);
  assert.equal(hints.default, schema.properties.default.description);
  assert.equal(hints.id, schema.properties.launchers.items.properties.id.description);
  assert.equal(hints.label, schema.properties.launchers.items.properties.label.description);
  assert.equal(hints.program, schema.properties.launchers.items.properties.command.description);
});

test("the servers schema is read from its own collection, and a field without a description keeps the fallback", () => {
  const schema = schemaFile("server-config.schema.json");
  const hints = hintsFrom(schema, "servers");
  assert.equal(hints.path, schema.properties.servers.items.properties.path.description);
  assert.equal(hints.id, schema.properties.servers.items.properties.id.description);
  assert.equal(schema.properties.servers.items.properties.label.description, undefined);
  assert.equal(hints.label, FALLBACK_HINTS.label);
  assert.equal(hints.default, FALLBACK_HINTS.default, "servers have no default launcher");
});

test("anything that is not a schema gives the fallbacks, never an error", () => {
  for (const schema of [undefined, null, 7, "x", [], {}, { properties: null }, { properties: { launchers: 3 } }]) {
    assert.deepEqual(hintsFrom(schema, "launchers"), FALLBACK_HINTS);
  }
  assert.deepEqual(hintsFrom({ properties: { root: { description: "   " } } }, "launchers"), FALLBACK_HINTS);
});
