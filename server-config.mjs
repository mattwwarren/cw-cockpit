// Server commands are an independent allowlist: never inherit agent launcher defaults.
import { readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { MAX_CONFIG_BYTES } from "./config-editor.mjs";
import { errCode, errMessage, isJsonObject } from "./errors.mjs";
import { expandHome, normalizeConfig, resolveInRoot } from "./launcher.mjs";
import { templateNames } from "./public/lib/template-values.js";

/** @typedef {import('./launcher.mjs').Launcher & {path: string}} ServerCommand */
/** @typedef {{root: string, servers: ServerCommand[], warnings: string[]}} ServerConfig */

export const SERVER_CONFIG_KEYS = {
  top: ["$schema", "root", "servers"],
  server: ["id", "label", "command", "env", "path"],
};

/** @type {Record<string, unknown>} */
export const SERVER_CONFIG_SCHEMA = JSON.parse(
  readFileSync(new URL("./server-config.schema.json", import.meta.url), "utf8"),
);

export function defaultServerConfigText() {
  return `${JSON.stringify({ root: "~/workspace", servers: [] }, null, 2)}\n`;
}

/**
 * @param {unknown} text
 * @param {{home?: string}} [opts]
 * @returns {Promise<{validation: import('./config-editor.mjs').ConfigValidation, config: ServerConfig}>}
 */
async function parseServerConfig(text, { home = homedir() } = {}) {
  const config = {
    root: join(home, "workspace"),
    servers: /** @type {ServerCommand[]} */ ([]),
    warnings: /** @type {string[]} */ ([]),
  };
  const problems = config.warnings;
  const result = () => ({
    config,
    validation: {
      ok: problems.length === 0,
      problems,
      summary: {
        root: config.root,
        default: "",
        launchers: [],
        servers: config.servers.map(({ id, label }) => ({ id, label })),
      },
    },
  });
  if (typeof text !== "string") {
    problems.push("config text must be a string");
    return result();
  }
  if (Buffer.byteLength(text) > MAX_CONFIG_BYTES) {
    problems.push(`config is larger than ${MAX_CONFIG_BYTES} bytes`);
    return result();
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    problems.push(`invalid JSON: ${errMessage(err)}`);
    return result();
  }
  if (!isJsonObject(raw)) {
    problems.push("the top level must be a JSON object");
    return result();
  }
  for (const key of Object.keys(raw)) if (!SERVER_CONFIG_KEYS.top.includes(key)) problems.push(`unknown key "${key}"`);
  if (raw.$schema !== undefined && typeof raw.$schema !== "string") problems.push("$schema must be a string");
  if (raw.root !== undefined) {
    if (typeof raw.root !== "string" || !raw.root.trim()) problems.push("root must be a non-empty string");
    else config.root = expandHome(raw.root.trim(), home);
  }
  if (!config.root.startsWith("/")) problems.push("root must be absolute or start with ~/");
  try {
    await resolveInRoot(config.root);
  } catch (err) {
    problems.push(errMessage(err));
  }
  if (!Array.isArray(raw.servers)) {
    problems.push("servers must be an array");
    return result();
  }
  const seen = new Set();
  for (const [i, value] of raw.servers.entries()) {
    const where = `servers[${i}]`;
    if (!isJsonObject(value)) {
      problems.push(`${where} must be an object`);
      continue;
    }
    for (const key of Object.keys(value))
      if (!SERVER_CONFIG_KEYS.server.includes(key)) problems.push(`${where}: unknown key "${key}"`);
    if (value.label !== undefined && typeof value.label !== "string") {
      problems.push(`${where}.label must be a string`);
      continue;
    }
    if (value.command === null) {
      problems.push(`${where}.command must be an argv array; server commands cannot be login shells`);
      continue;
    }
    if (seen.has(value.id)) {
      problems.push(`${where}.id is a duplicate`);
      continue;
    }
    seen.add(value.id);
    const { path = "", ...launcher } = value;
    const normalized = normalizeConfig({ root: config.root, launchers: [launcher] }, { home });
    if (normalized.warnings.length) {
      problems.push(...normalized.warnings.map((p) => `${where}: ${p}`));
      continue;
    }
    if (templateNames(normalized.launchers[0]?.command ?? null).length) {
      problems.push(`${where}.command cannot use launch-time {{value}} placeholders`);
      continue;
    }
    if (typeof path !== "string") {
      problems.push(`${where}.path must be a string`);
      continue;
    }
    if (path.startsWith("~/")) {
      problems.push(`${where}.path must be relative to root; omit the ~/workspace prefix or change root`);
      continue;
    }
    try {
      await resolveInRoot(config.root, path);
    } catch (err) {
      problems.push(`${where}.path: ${errMessage(err)}`);
      continue;
    }
    config.servers.push({ ...normalized.launchers[0], path });
  }
  return result();
}

/** @param {unknown} text @param {{home?: string}} [opts] */
export async function validateServerConfigText(text, opts = {}) {
  return (await parseServerConfig(text, opts)).validation;
}

/** @param {string} path @param {{home?: string}} [opts] @returns {Promise<ServerConfig>} */
export async function loadServerConfig(path, opts = {}) {
  let text;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    return {
      root: join(opts.home ?? homedir(), "workspace"),
      servers: [],
      warnings: errCode(err) === "ENOENT" ? [] : [`cannot read server config: ${errMessage(err)}`],
    };
  }
  const { config, validation } = await parseServerConfig(text, opts);
  // Fail closed: a typo must never substitute a launcher or partially apply an allowlist.
  return validation.ok ? config : { ...config, servers: [] };
}
