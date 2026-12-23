// The config's `keybindings` block (RFC 0002 D-5, D-6): declared in the schema, refused on save with a
// problem that names the shortcut, and replaced by the default when a hand-edited file is wrong. The
// rules themselves are tested in keybindings.test.mjs.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, mock, test } from "node:test";
import {
  CONFIG_SCHEMA,
  MAX_CONFIG_BYTES,
  readEditorState,
  saveConfigText,
  validateConfigText,
} from "../config-editor.mjs";
import { readKeybindings, readLiveShortcuts, startupKeybindings } from "../keybindings-config.mjs";
import { hydrate, toDocument, unsupportedPaths } from "../public/lib/config-doc.js";
import { placeProblems } from "../public/lib/config-problems.js";
import { settingFields, settingsLayout } from "../public/lib/config-schema.js";
import { SHORTCUTS } from "../public/lib/shortcuts.js";
import { SERVER_CONFIG_SCHEMA } from "../server-config.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";
import { launchersResponse } from "./launchers-api-stub.mjs";

const tmp = mkdtempSync(join(tmpdir(), "keybindings-config-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

const LAUNCHERS = [{ id: "sh", label: "Shell", command: ["sh"] }];
const config = (/** @type {unknown} */ keybindings) => ({
  root: tmp,
  default: "sh",
  launchers: LAUNCHERS,
  keybindings,
});
const text = (/** @type {unknown} */ keybindings) => JSON.stringify(config(keybindings));
const problemsOf = async (/** @type {unknown} */ keybindings) => (await validateConfigText(text(keybindings))).problems;

const DEFAULTS = Object.fromEntries(SHORTCUTS.map((s) => [s.id, s.keys]));
const keysOf = (/** @type {import("../public/lib/shortcuts.js").Shortcut[]} */ shortcuts) =>
  Object.fromEntries(shortcuts.map((s) => [s.id, s.keys]));

const GOOD = { "new-note": { linux: "Control+Alt+K" }, "close-tab": null };
const PROTECTED = { ...GOOD, "new-tab": { linux: "Control+C" } };
const PROTECTED_PROBLEM = /^keybindings\.new-tab\.linux: "Control\+C" is a protected terminal key \(.+\)$/;
const EFFECTIVE = {
  ...DEFAULTS,
  "new-note": { linux: "Control+Alt+K", mac: DEFAULTS["new-note"]?.mac },
  "close-tab": { linux: "", mac: "" },
};

let count = 0;
/** A config file of its own, in a directory of its own. */
function file(/** @type {string} */ content) {
  const dir = mkdtempSync(join(tmp, `case-${++count}-`));
  const path = join(dir, "config.json");
  writeFileSync(path, content);
  return { dir, path };
}

test("the schema declares keybindings as a named custom editor, not a generic field", () => {
  assert.deepEqual(
    settingsLayout(CONFIG_SCHEMA).filter((e) => e.kind === "custom" && e.path === "keybindings"),
    [{ kind: "custom", path: "keybindings", editor: "keybindings-table" }],
  );
});

test("the shortcuts come right after the last plain setting, Keep awake", () => {
  const paths = settingsLayout(CONFIG_SCHEMA).map((e) => (e.kind === "field" ? e.field.path : e.path));
  assert.equal(paths.indexOf("keybindings"), paths.indexOf("power.keepAwake") + 1);
});

test("valid overrides, an unbound shortcut and an empty block have no problems", async () => {
  for (const block of [undefined, {}, { "close-tab": null }, GOOD]) {
    assert.deepEqual(await problemsOf(block), [], JSON.stringify(block));
  }
});

test("each problem names the shortcut, and the platform when it is about one", async () => {
  const [refused, ...others] = await problemsOf({ "new-tab": { linux: "Control+C" } });
  assert.match(refused ?? "", PROTECTED_PROBLEM);
  assert.deepEqual(others, []);
  assert.deepEqual(await problemsOf({ "new-tab": { mac: "Command+Shift+N" } }), [
    'keybindings.new-tab.mac: "Command+Shift+N" is already used by "new-note"',
  ]);
  assert.deepEqual(await problemsOf({ "new-tabb": null }), ["keybindings.new-tabb: unknown shortcut id"]);
  assert.deepEqual(await problemsOf({ "new-tab": "Control+Alt+K" }), [
    'keybindings.new-tab: must be an object with "linux" and "mac" strings, or null',
  ]);
  for (const block of [null, "Control+Alt+K", []]) {
    assert.deepEqual(await problemsOf(block), [
      "keybindings: must be an object of shortcut id to {linux, mac} or null",
    ]);
  }
});

test("saving an invalid keybinding is refused and the file on disk is unchanged", async () => {
  const before = text(GOOD);
  const { dir, path } = file(before);
  const result = await saveConfigText(path, text(PROTECTED));
  assert.equal(result.saved, false);
  assert.equal(result.validation.problems.length, 1);
  assert.match(result.validation.problems[0] ?? "", PROTECTED_PROBLEM);
  assert.equal(readFileSync(path, "utf8"), before);
  assert.deepEqual(readdirSync(dir), ["config.json"], "no backup and no temporary file");
});

test("a hand-edited invalid keybinding loads as the default with a warning; the others still apply", async () => {
  const { shortcuts, problems } = await readKeybindings(file(text(PROTECTED)).path);
  assert.deepEqual(keysOf(shortcuts), EFFECTIVE);
  assert.equal(problems.length, 1);
  assert.match(problems[0] ?? "", PROTECTED_PROBLEM);
});

test("a missing, unreadable, non-object or oversized file gives the defaults and no warning of its own", async () => {
  const oversized = JSON.stringify({ ...config(PROTECTED), pad: "x".repeat(MAX_CONFIG_BYTES) });
  const paths = [join(tmp, "missing.json"), ...["{ nope", "null", oversized].map((content) => file(content).path)];
  for (const path of paths) {
    const { shortcuts, problems } = await readKeybindings(path);
    assert.deepEqual(keysOf(shortcuts), DEFAULTS, path);
    assert.deepEqual(problems, [], path);
  }
});

test("/api/launchers reports the refused keybinding and still serves the launchers", async () => {
  const body = await launchersResponse(file(text(PROTECTED)).path);
  assert.equal(body.warnings.length, 1);
  assert.match(body.warnings[0], PROTECTED_PROBLEM);
  assert.equal(body.launchers.length, 1);
});

test("/api/launchers carries the effective bindings for the page: overrides applied, defaults otherwise", async () => {
  for (const block of [GOOD, PROTECTED]) {
    assert.deepEqual((await launchersResponse(file(text(block)).path)).effectiveBindings, EFFECTIVE);
  }
  assert.deepEqual((await launchersResponse(join(tmp, "missing.json"))).effectiveBindings, DEFAULTS);
});

test("the live shortcuts follow the file for app-scope keys; main-scope ones keep the keys of the first read", async () => {
  const quit = { linux: "Control+Alt+J", mac: "Command+Alt+J" };
  const { path } = file(text({ quit, "new-note": { linux: "Control+Alt+M" } }));
  await startupKeybindings(path);
  writeFileSync(path, text({ ...GOOD, quit: { linux: "Control+Alt+O" }, "open-file": null }));
  const expected = { ...EFFECTIVE, quit, "open-file": { linux: "", mac: "" } };
  assert.deepEqual(keysOf(await readLiveShortcuts(path)), expected);
  assert.deepEqual(keysOf(await readLiveShortcuts(join(tmp, "missing.json"))), DEFAULTS);
});

test("the startup keybindings are read once per file and log one warning, whatever is wrong in it", async (t) => {
  const warn = mock.method(console, "warn", () => {});
  t.after(() => warn.mock.restore());

  const good = file(text(GOOD)).path;
  assert.deepEqual(keysOf((await startupKeybindings(good)).shortcuts), EFFECTIVE);
  assert.equal(warn.mock.callCount(), 0, "nothing to warn about");

  const bad = file(text({ ...PROTECTED, quit: { linux: "Control+D" } })).path;
  const [first, second] = await Promise.all([startupKeybindings(bad), startupKeybindings(bad)]);
  assert.equal(first, second, "main and the server share one read");
  assert.deepEqual(keysOf(first.shortcuts), EFFECTIVE);
  await startupKeybindings(bad);
  assert.equal(warn.mock.callCount(), 1);
  const line = String(warn.mock.calls[0]?.arguments[0]);
  for (const path of ["keybindings.new-tab.linux: ", "keybindings.quit.linux: "]) assert.ok(line.includes(path), line);
  assert.ok(!line.includes("\n"), "one line");
});

test("/api/launchers carries the main-scope bindings of the first read, alternates included", async () => {
  const mainIds = SHORTCUTS.filter((s) => s.scope === "main").map((s) => s.id);
  const defaults = (await launchersResponse(join(tmp, "missing.json"))).mainBindings;
  assert.deepEqual(Object.keys(defaults), mainIds);
  assert.deepEqual(defaults["zoom-in"].alternates, SHORTCUTS.find((s) => s.id === "zoom-in")?.alternates);

  const keys = { linux: "Control+Alt+K", mac: "Command+Alt+K" };
  const { path } = file(text({ "zoom-in": keys }));
  assert.deepEqual((await launchersResponse(path)).mainBindings["zoom-in"], { keys });
  writeFileSync(path, text({}));
  const later = await launchersResponse(path);
  assert.deepEqual(later.mainBindings["zoom-in"], { keys }, "main still runs what it started with");
  assert.deepEqual(later.effectiveBindings["zoom-in"], DEFAULTS["zoom-in"], "the file as it is now");
});

test("a server reads main's keys as it starts, before any request", { timeout: 5000 }, async (t) => {
  const warned = new Promise((resolve) => mock.method(console, "warn", resolve));
  t.after(() => mock.restoreAll());
  createTerminalsApi(/** @type {any} */ ({ configPath: file(text(PROTECTED)).path }));
  assert.match(String(await warned), /keybindings\.new-tab\.linux/);
});

test("the editor state carries the effective bindings: overrides applied, a refused one at its default", async () => {
  for (const block of [GOOD, PROTECTED]) {
    assert.deepEqual((await readEditorState(file(text(block)).path)).effectiveBindings, EFFECTIVE);
  }
});

test("the editor state has the default bindings when the file is missing, oversized or not a config", async () => {
  const oversized = JSON.stringify({ ...config(GOOD), pad: "x".repeat(MAX_CONFIG_BYTES) });
  const paths = [join(tmp, "missing.json"), ...["{ nope", "null", oversized].map((content) => file(content).path)];
  for (const path of paths) assert.deepEqual((await readEditorState(path)).effectiveBindings, DEFAULTS, path);
});

test("the server-command editor state has no bindings: its schema has no keybindings", async () => {
  const path = file(JSON.stringify({ root: tmp, servers: [] })).path;
  for (const schema of [SERVER_CONFIG_SCHEMA, {}]) {
    assert.equal("effectiveBindings" in (await readEditorState(path, { schema })), false);
  }
});

test("the editor document carries the block as its own field and writes it back as it was", () => {
  const fields = settingFields(CONFIG_SCHEMA);
  for (const block of [GOOD, PROTECTED, {}, null, "Control+Alt+K", ["x"]]) {
    const { doc, notes } = hydrate(config(block), "launchers", CONFIG_SCHEMA);
    assert.deepEqual(doc.keybindings, block);
    assert.deepEqual(notes, []);
    assert.deepEqual(unsupportedPaths(doc, "launchers", fields), []);
    assert.deepEqual(toDocument(doc, "launchers"), config(block));
  }
});

test("the document is a copy: editing it never changes the JSON it was read from", () => {
  const raw = config({ "new-note": { linux: "Control+Alt+K" } });
  const { doc } = hydrate(raw, "launchers", CONFIG_SCHEMA);
  /** @type {any} */ (doc.keybindings)["new-note"].linux = "Control+Alt+J";
  assert.deepEqual(raw, config({ "new-note": { linux: "Control+Alt+K" } }));
});

test("a config without the block does not gain one", () => {
  const { doc } = hydrate({ root: tmp, default: "sh", launchers: LAUNCHERS }, "launchers", CONFIG_SCHEMA);
  assert.equal("keybindings" in doc, false);
  assert.equal("keybindings" in toDocument(doc, "launchers"), false);
});

test("in the server-command file keybindings stays an unsupported setting", () => {
  const raw = { root: tmp, servers: [], keybindings: GOOD };
  const { doc } = hydrate(raw, "servers", SERVER_CONFIG_SCHEMA);
  assert.equal("keybindings" in doc, false);
  assert.deepEqual(unsupportedPaths(doc, "servers", settingFields(SERVER_CONFIG_SCHEMA)), ["keybindings"]);
  assert.deepEqual(toDocument(doc, "servers"), raw);
  const { doc: plain } = hydrate({ root: tmp, servers: [] }, "servers", SERVER_CONFIG_SCHEMA);
  assert.equal("keybindings" in toDocument({ ...plain, keybindings: GOOD }, "servers"), false);
});

test("keybinding problems land on the keybindings widget word for word", () => {
  const { doc } = hydrate(config(PROTECTED), "launchers", CONFIG_SCHEMA);
  const problems = [
    'keybindings.new-tab.linux: "Control+C" is a protected terminal key (Ctrl+letter)',
    "keybindings.new-tabb: unknown shortcut id",
    "keybindings: must be an object of shortcut id to {linux, mac} or null",
  ];
  const paths = settingFields(CONFIG_SCHEMA).map((f) => f.path);
  const placed = placeProblems(problems, doc, "launchers", paths);
  assert.deepEqual(placed.general, { keybindings: problems });
  assert.equal(placed.count, 3);
});
