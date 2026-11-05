// Small helpers for values that arrive as `unknown`: parsed JSON and caught errors.
// A leaf module (no imports) so every other module can depend on it without cycles.

/** @typedef {Record<string, unknown>} JsonObject */

/**
 * @param {unknown} v
 * @returns {v is JsonObject}
 */
export function isJsonObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/**
 * Message text of an `unknown` thrown value; falls back to `String(err)`.
 * @param {unknown} err
 * @returns {string}
 */
export function errMessage(err) {
  return String((isJsonObject(err) ? err.message : undefined) ?? err);
}

/**
 * `err.code` of an `unknown` thrown value (Node system errors carry a string code).
 * @param {unknown} err
 * @returns {unknown}
 */
export function errCode(err) {
  return isJsonObject(err) ? err.code : undefined;
}

/**
 * `err.stderr` of an `unknown` thrown value, as text ("" when absent).
 * @param {unknown} err
 * @returns {string}
 */
export function errStderr(err) {
  return isJsonObject(err) ? String(err.stderr ?? "") : "";
}
