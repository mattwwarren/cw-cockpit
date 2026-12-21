// The enforcement for "every setting is in the editor": the schema is the one list of settings, the
// generic form renders what it describes, and nothing may be a runtime setting without being in it.
//  - every schema property is either a generic field, or declared as custom by name, or hidden;
//  - every COCKPIT_* name in the server's source is either an `x-env` of a schema setting or on the
//    explicit env-only list below, each with its reason;
//  - every setting is validated, and the settings the server reads at startup follow the one
//    precedence: environment, then the saved value, then the schema's default.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { CONFIG_SCHEMA, readEditorState, VALIDATED_ELSEWHERE, validateConfigText } from "../config-editor.mjs";
import { cwFeedConfig } from "../cw-feed-config.mjs";
import { envOverrides, envValue, resolveSetting } from "../env-overrides.mjs";
import { hydrate, MODES, removeUnsupported, toDocument, unsupportedPaths } from "../public/lib/config-doc.js";
import { placeProblems } from "../public/lib/config-problems.js";
import {
  CUSTOM_EDITORS,
  getPath,
  parseSettingText,
  setSettingText,
  settingFields,
  settingProblems,
  settingsDocument,
  settingsLayout,
  settingText,
  unknownSettingPaths,
  valueProblems,
} from "../public/lib/config-schema.js";
import { readRuntimeSettings } from "../runtime-settings.mjs";
import { SERVER_CONFIG_SCHEMA } from "../server-config.mjs";

const ROOT = new URL("../", import.meta.url);
const tmp = mkdtempSync(join(tmpdir(), "config-schema-"));
after(() => rmSync(tmp, { recursive: true, force: true }));
const FIELDS = settingFields(CONFIG_SCHEMA);
const field = (/** @type {string} */ path) => {
  const found = FIELDS.find((f) => f.path === path);
  assert.ok(found, `the schema has ${path}`);
  return found;
};

// ---- (a) every schema property is rendered or declared custom ----

test("every schema property is a generic field or declared custom: none is left out of the editor", () => {
  for (const [name, schema, collection] of /** @type {[string, any, "launchers" | "servers"][]} */ ([
    ["config.schema.json", CONFIG_SCHEMA, "launchers"],
    ["server-config.schema.json", SERVER_CONFIG_SCHEMA, "servers"],
  ])) {
    const layout = settingsLayout(schema);
    const left = layout.filter((e) => e.kind === "unsupported").map((e) => e.path);
    assert.deepEqual(left, [], `${name}: properties the generic editor cannot draw and no x-editor names`);
    for (const entry of layout) {
      if (entry.kind === "custom")
        assert.ok(entry.editor in CUSTOM_EDITORS, `${name}: ${entry.path} names ${entry.editor}`);
    }
    assert.deepEqual(
      layout.filter((e) => e.kind === "collection").map((e) => e.path),
      [collection],
      `${name}: the one collection`,
    );
    // The collection's item form is hand-written (detail.js): every item property it has must be listed there.
    const items = schema.properties[collection].items.properties;
    assert.deepEqual(Object.keys(items).sort(), [...MODES[collection].itemKeys].sort(), `${name}: item properties`);
  }
});

test("the custom editors the schemas name are exactly the ones the editor has, and each has a widget", () => {
  const named = new Set(
    [CONFIG_SCHEMA, SERVER_CONFIG_SCHEMA].flatMap((schema) =>
      settingsLayout(schema).flatMap((e) => (e.kind === "custom" ? [e.editor] : [])),
    ),
  );
  assert.deepEqual([...named].sort(), Object.keys(CUSTOM_EDITORS).sort());
  const general = readFileSync(new URL("public/features/config-editor/general.js", ROOT), "utf8");
  for (const editor of Object.keys(CUSTOM_EDITORS))
    assert.ok(general.includes(`"${editor}"`), `general.js builds ${editor}`);
});

test("every generic field has a title and a description in the schema itself: that is what the form shows", () => {
  for (const f of FIELDS) {
    assert.ok(f.description.length > 20, `${f.path} has a description`);
    assert.ok(f.title && f.title !== f.key, `${f.path} has a title`);
  }
});

test("every setting is validated: a value of the wrong kind is a problem that names its path", async () => {
  const home = mkdtempSync(join(tmp, "home-"));
  mkdirSync(join(home, "workspace"));
  for (const f of FIELDS) {
    const bad = f.options || f.type === "string" ? 42 : "not a number";
    /** @type {Record<string, unknown>} */
    const config = { root: "~/workspace" };
    let node = config;
    const parts = f.path.split(".");
    for (const part of parts.slice(0, -1)) node = node[part] = {};
    node[parts.at(-1) ?? ""] = bad;
    const { problems } = await validateConfigText(JSON.stringify(config), { home });
    assert.ok(
      problems.some((p) => p.includes(f.path)),
      `${f.path}: ${JSON.stringify(problems)}`,
    );
    const handled = [...VALIDATED_ELSEWHERE].some((v) => f.path === v || f.path.startsWith(`${v}.`));
    assert.equal(
      settingProblems(config, [f], new Set()).length > 0,
      true,
      `${f.path} is checked from the schema${handled ? " too" : ""}`,
    );
  }
  for (const path of VALIDATED_ELSEWHERE) {
    assert.ok(
      FIELDS.some((f) => f.path === path || f.path.startsWith(`${path}.`)),
      `${path} is a schema setting (the list of settings checked elsewhere has no stale entry)`,
    );
  }
});

// ---- (b) every COCKPIT_* name in the server's source is in the schema or explained ----

/** Read by the server's source but deliberately not a setting: each one with why. */
const ENV_ONLY = {
  COCKPIT_ALLOW_LAN_LAUNCH:
    "security: opening terminals to a LAN bind is an explicit, per-launch act, not a file setting",
  COCKPIT_HOST: "bootstrap: the bind address is chosen before any config is read (phone/LAN launches)",
  COCKPIT_TOKEN: "secret: the session token is never written to a config file",
  COCKPIT_CONFIG: "bootstrap: it locates the config file itself",
  COCKPIT_SERVER_CONFIG: "bootstrap: it locates the server-commands file",
  COCKPIT_TMUX_SOCKET: "bootstrap and isolation: which tmux server this process uses (also read by pty_bridge.py)",
  COCKPIT_SESSION_RECORDS: "path override for a non-default tmux socket or test isolation; never needed otherwise",
  COCKPIT_CLAUDE_SESSIONS: "path override for a non-default tmux socket or test isolation; never needed otherwise",
  COCKPIT_USER_DATA: "bootstrap: Electron's storage is chosen before the app is ready; test isolation",
  COCKPIT_DESKTOP_PORT: "bootstrap: the window's own server port is bound before any config is read",
  COCKPIT_REMOTE_DEBUG_PORT: "diagnostic and security-sensitive: opens DevTools on loopback for one launch only",
  COCKPIT_SMOKE: "release smoke-test switch for one launch",
  COCKPIT_SMOKE_JS: "release smoke-test switch for one launch",
  COCKPIT_SHOT: "release smoke-test switch for one launch",
  CW_COCKPIT_NO_AUTO_INSTALL: "managed-machine opt-out read by the launcher before the app (or its config) exists",
  __CW_COCKPIT_PATH_START__: "not an environment variable: a marker the login-shell PATH probe prints",
  __CW_COCKPIT_PATH_END__: "not an environment variable: a marker the login-shell PATH probe prints",
};

/** The server's own source: the root modules and bridges, never tests or the browser's public/. */
const serverSources = () => {
  const rootFiles = readdirSync(ROOT).filter((n) => /\.(mjs|cjs|py)$/.test(n));
  const bin = readdirSync(new URL("bin/", ROOT)).map((n) => `bin/${n}`);
  return [...rootFiles, ...bin];
};

test("every COCKPIT_* name the server reads is a schema setting's x-env or on the env-only list", () => {
  const inSchema = new Set(FIELDS.flatMap((f) => (f.env ? [f.env] : [])));
  const found = new Map();
  for (const file of serverSources()) {
    for (const name of readFileSync(new URL(file, ROOT), "utf8").match(/(?<![$\w])[A-Z0-9_]*COCKPIT_[A-Z0-9_]+\b/g) ??
      []) {
      found.set(name, [...(found.get(name) ?? []), file]);
    }
  }
  const unaccounted = [...found.keys()].filter((name) => !inSchema.has(name) && !(name in ENV_ONLY));
  assert.deepEqual(
    unaccounted,
    [],
    "add an x-env to a setting in config.schema.json (so the editor shows it), or list it in ENV_ONLY with the reason it is not a setting",
  );
  // No stale entries either: a variable nothing reads any more must leave the list.
  for (const name of Object.keys(ENV_ONLY))
    assert.ok(found.has(name), `${name} is no longer in the server source: remove it`);
  for (const name of inSchema) assert.match(name, /^COCKPIT_[A-Z0-9_]+$/);
  for (const [name, reason] of Object.entries(ENV_ONLY)) assert.ok(reason.length > 15, `${name} needs a real reason`);
});

test("the schema's x-env settings: unique variables, and each is read at startup or by the board art", () => {
  const withEnv = FIELDS.filter((f) => f.env);
  assert.deepEqual(
    withEnv.map((f) => [f.path, f.env]),
    [
      ["artServerUrl", "COCKPIT_ART_URL"],
      ["cwFeedIntervalSeconds", "COCKPIT_CW_INTERVAL_S"],
      ["cwTickSeconds", "COCKPIT_CW_TICK_S"],
    ],
  );
  assert.equal(new Set(withEnv.map((f) => f.env)).size, withEnv.length);
  const art = readFileSync(new URL("board-art-cache.mjs", ROOT), "utf8");
  assert.ok(art.includes("COCKPIT_ART_URL"), "the art server variable the schema names is the one the code reads");
});

// ---- (c) the schema pins the constants the runtime uses ----

test("the cw timings: schema limits and defaults are the documented ones", () => {
  const interval = field("cwFeedIntervalSeconds");
  assert.deepEqual([interval.def, interval.min, interval.type, interval.advanced], [20, 5, "integer", true]);
  const tick = field("cwTickSeconds");
  assert.deepEqual([tick.def, tick.min, tick.type, tick.advanced], [30, 1, "integer", true]);
  assert.ok(interval.max && tick.max);
});

// ---- the typed document ----

test("text becomes the typed value, blank removes it, a select left on its default removes it", () => {
  const doc = { root: "~/workspace", settings: {}, extras: {} };
  setSettingText(doc, field("cwTickSeconds"), " 45 ");
  assert.equal(getPath(doc.settings, "cwTickSeconds"), 45);
  assert.equal(settingText(doc, field("cwTickSeconds")), "45");
  setSettingText(doc, field("cwTickSeconds"), "45s");
  assert.equal(doc.settings.cwTickSeconds, "45s", "kept as typed for the validator to explain");
  setSettingText(doc, field("cwTickSeconds"), "  ");
  assert.deepEqual(doc.settings, {});
  setSettingText(doc, field("appearance.theme"), "dark");
  setSettingText(doc, field("appearance.fontSize"), "16");
  assert.deepEqual(doc.settings, { appearance: { theme: "dark", fontSize: 16 } });
  setSettingText(doc, field("appearance.theme"), "system");
  setSettingText(doc, field("appearance.fontSize"), "");
  assert.deepEqual(doc.settings, {}, "an emptied group goes with its last value");
  setSettingText(doc, field("root"), "");
  assert.equal(doc.root, "", "root is always written");
});

test("choices and booleans use their options; numbers and unknown keys are handled by the schema", () => {
  const choice = { ...field("appearance.theme") };
  assert.equal(parseSettingText(choice, "light"), "light");
  assert.equal(parseSettingText(choice, "system"), undefined);
  const flag = /** @type {import("../public/lib/config-schema.js").SettingField} */ ({
    ...field("cwTickSeconds"),
    type: "boolean",
    options: [
      { value: "true", label: "On" },
      { value: "false", label: "Off" },
    ],
    def: true,
  });
  assert.equal(parseSettingText(flag, "false"), false);
  assert.equal(parseSettingText(flag, "true"), undefined);
  assert.deepEqual(valueProblems(flag, "yes"), ["cwTickSeconds: one of true, false"]);
  assert.deepEqual(valueProblems(flag, false), []);
  const number = /** @type {import("../public/lib/config-schema.js").SettingField} */ ({
    ...field("cwTickSeconds"),
    type: "number",
    min: 0.5,
  });
  assert.equal(parseSettingText(number, "1.5"), 1.5);
  assert.deepEqual(unknownSettingPaths({ appearance: { theme: "dark", colour: "red" }, cwTickSeconds: 3 }, FIELDS), [
    "appearance.colour",
  ]);
  assert.deepEqual(settingsDocument({ notesDir: "  ", appearance: { fontFamily: "" }, cwTickSeconds: 40 }), {
    cwTickSeconds: 40,
  });
});

test("limits are stated in words on the field that broke them", () => {
  const tick = field("cwTickSeconds");
  assert.deepEqual(valueProblems(tick, 0), ["cwTickSeconds: a whole number from 1 to 3600"]);
  assert.deepEqual(valueProblems(tick, 3601), ["cwTickSeconds: a whole number from 1 to 3600"]);
  assert.deepEqual(valueProblems(tick, 1.5), ["cwTickSeconds: a whole number from 1 to 3600"]);
  assert.deepEqual(valueProblems(tick, "30"), ["cwTickSeconds: a whole number from 1 to 3600"]);
  assert.deepEqual(valueProblems(tick, undefined), []);
  assert.deepEqual(
    [1, 30, 3600].flatMap((n) => valueProblems(tick, n)),
    [],
  );
  assert.deepEqual(valueProblems(field("cwFeedIntervalSeconds"), 4), [
    "cwFeedIntervalSeconds: a whole number from 5 to 3600",
  ]);
});

test("a saved config with a bad timing cannot be saved, and a good one validates clean", async () => {
  const home = mkdtempSync(join(tmp, "home-"));
  mkdirSync(join(home, "workspace"));
  const text = (/** @type {Record<string, unknown>} */ extra) => JSON.stringify({ root: "~/workspace", ...extra });
  assert.deepEqual(
    (await validateConfigText(text({ cwFeedIntervalSeconds: 5, cwTickSeconds: 30 }), { home })).problems,
    [],
  );
  const bad = await validateConfigText(text({ cwFeedIntervalSeconds: 2, cwTickSeconds: "soon" }), { home });
  assert.deepEqual(bad.problems, [
    "cwFeedIntervalSeconds: a whole number from 5 to 3600",
    "cwTickSeconds: a whole number from 1 to 3600",
  ]);
});

// ---- environment precedence ----

test("an environment value wins over a saved one, which wins over the default", () => {
  const tick = field("cwTickSeconds");
  assert.deepEqual(resolveSetting(tick, undefined, {}), { value: 30, source: "default" });
  assert.deepEqual(resolveSetting(tick, 45, {}), { value: 45, source: "file" });
  assert.deepEqual(resolveSetting(tick, 45, { COCKPIT_CW_TICK_S: "60" }), { value: 60, source: "env" });
  assert.deepEqual(
    resolveSetting(tick, 0, {}),
    { value: 30, source: "default" },
    "a saved value out of range is not used",
  );
  assert.deepEqual(
    resolveSetting(tick, 45, { COCKPIT_CW_TICK_S: "soon" }),
    { value: 45, source: "file" },
    "an unusable one is ignored",
  );
  assert.deepEqual(envValue(tick, "99999"), { usable: true, value: 3600 }, "clamped to the schema's range");
  assert.deepEqual(envValue(field("cwFeedIntervalSeconds"), "1"), { usable: true, value: 5 });
  assert.deepEqual(envValue(field("cwFeedIntervalSeconds"), ""), { usable: false, value: null });
  assert.deepEqual(
    envValue(field("artServerUrl"), ""),
    { usable: true, value: "" },
    "an empty art URL deliberately overrides",
  );
});

test("the overrides the editor is told about: the variable and its text, only where one is in force", async () => {
  assert.deepEqual(envOverrides(FIELDS, {}), {});
  assert.deepEqual(
    envOverrides(FIELDS, { COCKPIT_ART_URL: "https://a.example", COCKPIT_CW_TICK_S: "x", COCKPIT_CW_INTERVAL_S: "9" }),
    {
      artServerUrl: { env: "COCKPIT_ART_URL", value: "https://a.example" },
      cwFeedIntervalSeconds: { env: "COCKPIT_CW_INTERVAL_S", value: "9" },
    },
  );
  const path = join(tmp, "state.json");
  writeFileSync(path, "{}");
  const state = await readEditorState(path, { env: { COCKPIT_CW_TICK_S: "12" } });
  assert.deepEqual(state.overrides, { cwTickSeconds: { env: "COCKPIT_CW_TICK_S", value: "12" } });
  assert.deepEqual((await readEditorState(path, { env: {} })).overrides, {});
  assert.deepEqual((await readEditorState(path, { schema: SERVER_CONFIG_SCHEMA, env: process.env })).overrides, {});
});

test("the server reads the cw timings from the config file, the environment first", async () => {
  const path = join(tmp, "runtime.json");
  assert.deepEqual(await cwFeedConfig(join(tmp, "missing.json"), {}), { intervalMs: 20000, tickSeconds: 30 });
  writeFileSync(path, JSON.stringify({ cwFeedIntervalSeconds: 7, cwTickSeconds: 45 }));
  assert.deepEqual(await cwFeedConfig(path, {}), { intervalMs: 7000, tickSeconds: 45 });
  assert.deepEqual(await cwFeedConfig(path, { COCKPIT_CW_INTERVAL_S: "10", COCKPIT_CW_TICK_S: "60" }), {
    intervalMs: 10000,
    tickSeconds: 60,
  });
  writeFileSync(path, JSON.stringify({ cwFeedIntervalSeconds: 1, cwTickSeconds: "x" }));
  assert.deepEqual(
    await cwFeedConfig(path, {}),
    { intervalMs: 20000, tickSeconds: 30 },
    "invalid saved values are not used",
  );
  writeFileSync(path, "{ not json");
  assert.equal((await readRuntimeSettings(path, {})).cwTickSeconds?.source, "default");
});

// ---- the document ----

test("a config with every setting round-trips through the editor's document; unknown keys are kept and flagged", () => {
  const raw = {
    root: "~/workspace",
    default: "a",
    launchers: [{ id: "a", command: null }],
    notesDir: "notes",
    artServerUrl: "https://art.example.test",
    appearance: { theme: "dark", fontFamily: "Fira Code", fontSize: 16 },
    cwFeedIntervalSeconds: 30,
    cwTickSeconds: 45,
  };
  const { doc, notes } = hydrate(raw, "launchers", CONFIG_SCHEMA);
  assert.deepEqual(notes, []);
  assert.deepEqual(toDocument(doc, "launchers"), raw);
  assert.deepEqual(unsupportedPaths(doc, "launchers", FIELDS), []);

  const odd = hydrate(
    { ...raw, surprise: 1, appearance: { theme: "dark", colour: "red" } },
    "launchers",
    CONFIG_SCHEMA,
  ).doc;
  assert.deepEqual(unsupportedPaths(odd, "launchers", FIELDS), ["surprise", "appearance.colour"]);
  assert.equal(toDocument(odd, "launchers").surprise, 1, "kept until removed");
  removeUnsupported(odd, "launchers", FIELDS);
  assert.deepEqual(unsupportedPaths(odd, "launchers", FIELDS), []);

  const without = hydrate(raw, "launchers").doc;
  assert.deepEqual(Object.keys(without.settings), [], "with no schema every setting is an unsupported extra");
  assert.deepEqual(unsupportedPaths(without, "launchers").sort(), [
    "appearance",
    "artServerUrl",
    "cwFeedIntervalSeconds",
    "cwTickSeconds",
    "notesDir",
  ]);
});

test("a setting's server problem lands on its own field", () => {
  const { doc } = hydrate({ root: "~/w", launchers: [] }, "launchers", CONFIG_SCHEMA);
  const placed = placeProblems(
    ["cwTickSeconds: a whole number from 1 to 3600", "appearance.theme: one of system, light, dark", 'unknown key "x"'],
    doc,
    "launchers",
    FIELDS.map((f) => f.path),
  );
  assert.deepEqual(placed.general.cwTickSeconds, ["A whole number from 1 to 3600"]);
  assert.deepEqual(placed.general["appearance.theme"], ["One of system, light, dark"]);
  assert.equal(placed.general.other?.length, 1);
});
