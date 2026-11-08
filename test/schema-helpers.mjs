import assert from "node:assert/strict";
import { isJsonObject } from "../errors.mjs";

/**
 * Narrow the editor schema's `properties[key]` collection (a JSON Schema array-of-objects field)
 * to the pieces the tests inspect. Schemas are parsed JSON, so every level is `unknown`.
 * @param {Record<string, unknown>} schema
 * @param {string} key
 * @returns {{ collection: import("../errors.mjs").JsonObject, itemKeys: string[] }}
 */
export function collectionOf(schema, key) {
  const properties = schema.properties;
  assert.ok(isJsonObject(properties), "schema.properties is an object");
  const collection = properties[key];
  assert.ok(isJsonObject(collection), `schema.properties.${key} is an object`);
  const items = collection.items;
  assert.ok(isJsonObject(items), `schema.properties.${key}.items is an object`);
  const itemProperties = items.properties;
  assert.ok(isJsonObject(itemProperties), `schema.properties.${key}.items.properties is an object`);
  return { collection, itemKeys: Object.keys(itemProperties) };
}
