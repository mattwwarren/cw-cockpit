import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { readEditorState, saveConfigText } from "../config-editor.mjs";
import {
  defaultServerConfigText,
  loadServerConfig,
  SERVER_CONFIG_KEYS,
  SERVER_CONFIG_SCHEMA,
  validateServerConfigText,
} from "../server-config.mjs";
import { collectionOf } from "./schema-helpers.mjs";

let home;
let root;
before(async () => {
  home = await mkdtemp(join(tmpdir(), "cockpit-servers-"));
  root = join(home, "workspace");
  await mkdir(join(root, "project"), { recursive: true });
});
after(async () => rm(home, { recursive: true, force: true }));
const text = (servers, extra = {}) => JSON.stringify({ root, servers, ...extra });
const preset = { id: "dev", label: "Dev", path: "project", command: ["node", "server.js"] };

test("server editor schema lists the server config fields", () => {
  assert.deepEqual(Object.keys(SERVER_CONFIG_SCHEMA.properties).sort(), [...SERVER_CONFIG_KEYS.top].sort());
  const { collection, itemKeys } = collectionOf(SERVER_CONFIG_SCHEMA, "servers");
  assert.deepEqual(itemKeys.sort(), [...SERVER_CONFIG_KEYS.server].sort());
  assert.equal(collection["x-editor-collection"], true);
});

test("server defaults are empty and never contain launcher agents", async () => {
  assert.deepEqual(JSON.parse(defaultServerConfigText()).servers, []);
  const missing = await loadServerConfig(join(home, "missing.json"), { home });
  assert.deepEqual(missing.servers, []);
  assert.deepEqual(missing.warnings, []);
  assert.equal((await validateServerConfigText(defaultServerConfigText(), { home })).ok, true);
});

test("server validation rejects shells, typo keys, invalid argv and duplicate IDs", async () => {
  for (const servers of [
    [{ ...preset, command: null }],
    [{ ...preset, command: "node server.js" }],
    [{ ...preset, command: [] }],
    [{ ...preset, label: 42 }],
    [{ ...preset, env: { BAD: 3 } }],
    [{ ...preset, command: ["node", "x;"] }],
    [{ ...preset, comand: ["node"] }],
    [preset, preset],
  ]) {
    assert.equal((await validateServerConfigText(text(servers))).ok, false, JSON.stringify(servers));
  }
  assert.equal((await validateServerConfigText(JSON.stringify({ root, launchers: [preset] }))).ok, false);
  assert.equal((await validateServerConfigText(text([preset]))).ok, true);
});

test("server commands cannot use launch-time template values", async () => {
  const result = await validateServerConfigText(text([{ ...preset, command: ["node", "server.js", "{{client}}"] }]));
  assert.equal(result.ok, false);
  assert.match(result.problems.join(" "), /cannot use launch-time/);
  const env = await validateServerConfigText(text([{ ...preset, env: { CLIENT: "{{client}}" } }]));
  assert.equal(env.ok, false);
  assert.match(env.problems.join(" "), /cannot use launch-time/);
});

test("server command directories reject traversal and symlink escapes", async () => {
  await symlink(home, join(root, "escape"));
  for (const path of ["../", "/tmp", "~/workspace/project", "escape", "missing", 5]) {
    assert.equal((await validateServerConfigText(text([{ ...preset, path }]))).ok, false, String(path));
  }
});

test("invalid disk config fails closed, including a valid preset next to an invalid one", async () => {
  const file = join(home, "invalid.json");
  for (const content of [
    "{",
    text([preset, { ...preset, id: "bad", command: null }]),
    JSON.stringify({ root, launchers: [{ id: "claude", command: ["claude"] }] }),
  ]) {
    await writeFile(file, content);
    const config = await loadServerConfig(file);
    assert.deepEqual(config.servers, []);
    assert.ok(config.warnings.length);
  }
});

test("dedicated editor uses its own template and atomic validation/save", async () => {
  const file = join(home, "servers.json");
  const state = await readEditorState(file, { defaultText: defaultServerConfigText() });
  assert.deepEqual(JSON.parse(state.text).servers, []);
  assert.equal((await saveConfigText(file, text([preset]), { validate: validateServerConfigText })).saved, true);
  const loaded = await loadServerConfig(file);
  assert.equal(loaded.servers[0].id, "dev");
  assert.equal(loaded.servers[0].path, "project");
  assert.equal(
    (await saveConfigText(file, text([{ ...preset, command: null }]), { validate: validateServerConfigText })).saved,
    false,
  );
  assert.equal(await readFile(file, "utf8"), `${text([preset])}\n`);
});
