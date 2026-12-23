import assert from "node:assert/strict";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  CONFIG_SCHEMA,
  defaultConfigText,
  MAX_CONFIG_BYTES,
  readArtServerUrl,
  readEditorState,
  saveConfigText,
  validateConfigText,
} from "../config-editor.mjs";
import { CONFIG_KEYS } from "../launcher.mjs";
import { settingFields, settingsLayout } from "../public/lib/config-schema.js";
import { collectionOf } from "./schema-helpers.mjs";

let tmp;
let home;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cockpit-cfged-"));
  home = join(tmp, "home");
  mkdirSync(join(home, "workspace"), { recursive: true }); // so the default root "~/workspace" exists
});
after(() => rmSync(tmp, { recursive: true, force: true }));

const good = (extra = {}) => JSON.stringify({ root: join(home, "workspace"), ...extra });
const problemsOf = async (text) => (await validateConfigText(text, { home })).problems.join(" | ");

test("launcher editor schema exposes the same config keys the runtime reads", () => {
  // normalizeConfig reads root, default and launchers; every other key is a setting the schema describes
  // to the generic form (test/config-schema.test.mjs makes sure none is left out of the editor).
  const settingKeys = new Set(settingFields(CONFIG_SCHEMA).map((f) => f.path.split(".")[0]));
  settingKeys.delete("root");
  // A setting with a hand-written widget (x-editor) is not a generic field, but it is a setting too.
  const customKeys = settingsLayout(CONFIG_SCHEMA).flatMap((e) => (e.kind === "custom" ? [e.path.split(".")[0]] : []));
  assert.deepEqual(
    Object.keys(CONFIG_SCHEMA.properties).sort(),
    [...new Set([...CONFIG_KEYS.top, ...settingKeys, ...customKeys])].sort(),
  );
  const { collection, itemKeys } = collectionOf(CONFIG_SCHEMA, "launchers");
  assert.deepEqual(itemKeys.sort(), [...CONFIG_KEYS.launcher].sort());
  assert.equal(collection["x-editor-collection"], true);
});

test("template: the default config text is valid JSON that validates clean", async () => {
  const text = defaultConfigText();
  assert.ok(text.endsWith("\n"));
  const v = await validateConfigText(text, { home });
  assert.deepEqual(v.problems, []);
  assert.equal(v.ok, true);
  assert.equal(v.summary?.default, "claude");
  assert.deepEqual(
    v.summary?.launchers.map((l) => l.id),
    ["claude", "codex", "opencode", "terminal"],
  );
});

test("validation: JSON syntax errors, empty text, wrong types and oversize are refused", async () => {
  const bad = await validateConfigText("{ not json", { home });
  assert.equal(bad.ok, false);
  assert.match(bad.problems[0], /^invalid JSON: /);
  assert.equal(bad.summary, null);

  assert.match(await problemsOf(""), /config is empty/);
  assert.match(await problemsOf("   \n"), /config is empty/);
  assert.match(await problemsOf("[]"), /top level must be a JSON object/);
  assert.match(await problemsOf("42"), /top level must be a JSON object/);
  assert.match((await validateConfigText(JSON.parse("123"), { home })).problems[0], /must be a string/);
  assert.match(await problemsOf(" ".repeat(MAX_CONFIG_BYTES + 1)), /larger than/);
});

test("validation: unknown keys are errors (the runtime ignores them, which is how a typo drops every preset)", async () => {
  assert.match(await problemsOf(good({ lauchers: [] })), /unknown key "lauchers"/);
  assert.match(
    await problemsOf(good({ launchers: [{ id: "a", command: null, enviroment: {} }] })),
    /launchers\[0\]: unknown key "enviroment"/,
  );
});

test("validation: every runtime warning blocks saving", async () => {
  /** @type {Record<string, [unknown, RegExp]>} */
  const cases = {
    "shell-string command": [{ id: "a", command: "claude --foo" }, /never a shell string/],
    "empty argv": [{ id: "a", command: [] }, /never a shell string/],
    "bad id": [{ id: "Has Space", command: null }, /id must match/],
    "non-object launcher": [7, /must be an object/],
    "bad env value": [{ id: "a", command: null, env: { OK: "1", NUM: 3 } }, /env\.NUM ignored/],
  };
  for (const [name, [launcher, pattern]] of Object.entries(cases)) {
    const v = await validateConfigText(good({ launchers: [launcher] }), { home });
    assert.equal(v.ok, false, name);
    assert.match(v.problems.join(" | "), pattern, name);
  }
  assert.match(
    await problemsOf(
      good({
        launchers: [
          { id: "a", command: null },
          { id: "a", command: null },
        ],
      }),
    ),
    /duplicate/,
  );
  assert.match(
    await problemsOf(good({ launchers: [{ id: "a", command: null }], default: "nope" })),
    /not a configured launcher/,
  );
});

test("validation: root must exist and be a directory", async () => {
  assert.match(await problemsOf(JSON.stringify({ root: join(tmp, "missing") })), /does not exist/);
  writeFileSync(join(tmp, "a-file"), "x");
  assert.match(await problemsOf(JSON.stringify({ root: join(tmp, "a-file") })), /is not a directory/);
  // "~" expands against the supplied home
  assert.equal((await validateConfigText(JSON.stringify({ root: "~/workspace" }), { home })).ok, true);
});

test("validation: a clean config reports what it resolves to", async () => {
  const v = await validateConfigText(
    good({
      default: "b",
      launchers: [
        { id: "a", command: null },
        { id: "b", label: "Bee", command: ["x"] },
      ],
    }),
    { home },
  );
  assert.equal(v.ok, true);
  assert.deepEqual(v.summary, {
    root: join(home, "workspace"),
    default: "b",
    launchers: [
      { id: "a", label: "a" },
      { id: "b", label: "Bee" },
    ],
  });
});

test("validation: values tmux or the OS cannot take are refused (NUL, trailing ';', '=' in the program)", async () => {
  const bad = (launcher) => problemsOf(good({ launchers: [{ id: "a", command: null, ...launcher }] }));
  assert.match(await bad({ command: ["x\u0000y"] }), /NUL character/);
  assert.match(await bad({ command: ["sh", "-c", "true", ";"] }), /command separator/, "a lone ';' argument");
  assert.match(await bad({ command: ["sh", "echo hi;"] }), /command separator/, "an argument ending in ';'");
  assert.match(await bad({ command: ["A=b", "x"] }), /may not contain '='/);
  assert.match(await bad({ command: ["x"], env: { A: "a\u0000b" } }), /env\.A ignored \(value contains a NUL/);
  assert.match(await bad({ command: ["x"], env: { A: "oops;" } }), /env\.A ignored \(value ends with ';'/);
  assert.match(await bad({ command: ["x"], label: "bad\u0000label" }), /label contains a NUL/);
  assert.equal(
    (
      await validateConfigText(good({ launchers: [{ id: "ok", command: ["x", "--flag=1"], env: { A: "b=c" } }] }), {
        home,
      })
    ).ok,
    true,
    "'=' is fine in arguments and values",
  );
});

// ---- saving ----

const path = (name) => join(tmp, name, "cw-cockpit", "config.json");

test("save: writes atomically with 0600, adds a trailing newline, creates parent directories", async () => {
  const p = path("fresh");
  const r = await saveConfigText(p, good(), { home });
  assert.equal(r.saved, true);
  assert.equal(readFileSync(p, "utf8"), `${good()}\n`);
  assert.equal(statSync(p).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(join(p, "..")), ["config.json"], "no temp files left behind");
});

test("save: .bak is the previous version; .orig is the first version ever overwritten and never changes", async () => {
  const p = path("backup");
  const v = [good(), good({ default: "terminal" }), good({ default: "codex" }), good({ default: "opencode" })];
  for (const text of v) await saveConfigText(p, text, { home });
  assert.equal(readFileSync(p, "utf8"), `${v[3]}\n`);
  assert.equal(readFileSync(`${p}.bak`, "utf8"), `${v[2]}\n`, ".bak is the immediately previous version");
  assert.equal(readFileSync(`${p}.orig`, "utf8"), `${v[0]}\n`, "the first version survives later saves");
  assert.deepEqual(readdirSync(join(p, "..")).sort(), ["config.json", "config.json.bak", "config.json.orig"]);
});

test("save: backups are 0600 even when the config they copy was 0644", async () => {
  const p = path("modes");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, good());
  chmodSync(p, 0o644);
  await saveConfigText(p, good({ default: "terminal" }), { home });
  for (const f of [p, `${p}.bak`, `${p}.orig`]) assert.equal(statSync(f).mode & 0o777, 0o600, f);
});

test("save: a symlink planted at .bak or .orig is replaced, never written through", async () => {
  const p = path("planted");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, good());
  for (const [name, victim] of [
    ["bak", "victim-bak.txt"],
    ["orig", "victim-orig.txt"],
  ]) {
    writeFileSync(join(p, "..", victim), "VICTIM");
    symlinkSync(join(p, "..", victim), `${p}.${name}`);
  }
  await saveConfigText(p, good({ default: "terminal" }), { home });
  assert.equal(
    readFileSync(join(p, "..", "victim-bak.txt"), "utf8"),
    "VICTIM",
    ".bak must not write through a symlink",
  );
  assert.equal(lstatSync(`${p}.bak`).isSymbolicLink(), false);
  assert.equal(readFileSync(`${p}.bak`, "utf8"), good());
  // .orig is keep-the-first: an existing entry (here a planted link) is left alone, and nothing is written through it
  assert.equal(readFileSync(join(p, "..", "victim-orig.txt"), "utf8"), "VICTIM");
});

test("save: a symlinked config stays a symlink and the REAL file is what changes", async () => {
  const realDir = join(tmp, "dotfiles");
  const linkDir = join(tmp, "linked", "cw-cockpit");
  mkdirSync(realDir, { recursive: true });
  mkdirSync(linkDir, { recursive: true });
  writeFileSync(join(realDir, "target.json"), good());
  symlinkSync(join(realDir, "target.json"), join(linkDir, "config.json"));
  const next = good({ default: "terminal" });
  assert.equal((await saveConfigText(join(linkDir, "config.json"), next, { home })).saved, true);
  assert.equal(lstatSync(join(linkDir, "config.json")).isSymbolicLink(), true, "the link must survive");
  assert.equal(readFileSync(join(realDir, "target.json"), "utf8"), `${next}\n`, "the real file is updated");
  assert.equal(readFileSync(join(realDir, "target.json.bak"), "utf8"), good(), "backups sit beside the real file");
  assert.deepEqual(readdirSync(linkDir), ["config.json"], "nothing is left in the link's directory");
});

test("save: a DANGLING symlink at .orig is replaced by a real backup (it must not block it forever)", async () => {
  const p = path("dangling-orig");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, good());
  symlinkSync(join(p, "..", "nowhere.txt"), `${p}.orig`);
  await saveConfigText(p, good({ default: "terminal" }), { home });
  assert.equal(lstatSync(`${p}.orig`).isSymbolicLink(), false);
  assert.equal(readFileSync(`${p}.orig`, "utf8"), good(), "the original is preserved");
  assert.throws(() => statSync(join(p, "..", "nowhere.txt")), /ENOENT/, "nothing was created through the link");
});

test("save: a dangling symlinked config keeps the link and creates the real file behind it", async () => {
  const realDir = join(tmp, "dotfiles-new");
  const linkDir = join(tmp, "linked-new", "cw-cockpit");
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(join(realDir, "target.json"), join(linkDir, "config.json")); // target does not exist yet
  assert.equal((await saveConfigText(join(linkDir, "config.json"), good(), { home })).saved, true);
  assert.equal(lstatSync(join(linkDir, "config.json")).isSymbolicLink(), true, "the link must survive");
  assert.equal(readFileSync(join(realDir, "target.json"), "utf8"), `${good()}\n`);
});

test("save: overlapping saves are serialized (no backup-file races), and the last one wins", async () => {
  const p = path("concurrent");
  await saveConfigText(p, good(), { home });
  const v = [good({ default: "terminal" }), good({ default: "codex" }), good({ default: "opencode" })];
  const results = await Promise.all(v.map((text) => saveConfigText(p, text, { home })));
  assert.deepEqual(
    results.map((r) => r.saved),
    [true, true, true],
  );
  assert.equal(readFileSync(p, "utf8"), `${v[2]}\n`, "the last submitted save wins");
  assert.equal(readFileSync(`${p}.bak`, "utf8"), `${v[1]}\n`);
  assert.equal(readFileSync(`${p}.orig`, "utf8"), `${good()}\n`);
  assert.deepEqual(readdirSync(join(p, "..")).sort(), ["config.json", "config.json.bak", "config.json.orig"]);
});

test("save: invalid text never touches the file or creates a backup", async () => {
  const p = path("invalid");
  await saveConfigText(p, good(), { home });
  const before = readFileSync(p, "utf8");
  for (const bad of ["{ nope", good({ lauchers: [] }), good({ launchers: [{ id: "a", command: "x y" }] }), "", 42]) {
    const r = await saveConfigText(p, bad, { home });
    assert.equal(r.saved, false, JSON.stringify(bad));
    assert.ok(r.validation.problems.length > 0);
  }
  assert.equal(readFileSync(p, "utf8"), before);
  assert.deepEqual(readdirSync(join(p, "..")), ["config.json"]);

  const fresh = path("never-written");
  assert.equal((await saveConfigText(fresh, "{ nope", { home })).saved, false);
  assert.throws(() => statSync(fresh), /ENOENT/);
});

// ---- reading ----

test("read: no file gives the template and exists=false; a file gives its text", async () => {
  const missing = await readEditorState(path("nothing-here"));
  assert.equal(missing.exists, false);
  assert.equal(missing.text, missing.defaultText);
  assert.equal(missing.defaultText, defaultConfigText());

  const p = path("present");
  await saveConfigText(p, good(), { home });
  const present = await readEditorState(p);
  assert.equal(present.exists, true);
  assert.equal(present.text, `${good()}\n`);
  assert.equal(present.path, p);
});

test("read: a file larger than the editor limit offers defaults without truncating it", async () => {
  const p = path("huge");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, "x".repeat(MAX_CONFIG_BYTES + 1));
  const state = await readEditorState(p);
  assert.equal(state.exists, true);
  assert.equal(state.tooLarge, true);
  assert.equal(state.text, defaultConfigText());
  assert.equal(readFileSync(p, "utf8").length, MAX_CONFIG_BYTES + 1, "the original file is left intact until save");
});

test("the saved board art origin is optional, with an explicit environment override", async () => {
  const path = join(tmp, "art.json");
  assert.equal(await readArtServerUrl(path, undefined), undefined);
  const valid = good({ artServerUrl: "https://home.example:8766/" });
  assert.equal(await problemsOf(valid), "");
  writeFileSync(path, valid);
  assert.equal(await readArtServerUrl(path, undefined), "https://home.example:8766");
  assert.equal(await readArtServerUrl(path, "http://other.example"), "http://other.example");
  for (const override of ["", "bad"]) assert.equal(await readArtServerUrl(path, override), undefined);
  for (const artServerUrl of [42, null, "https://user@home.example", "https://home.example/path", "file:///tmp"]) {
    const text = good({ artServerUrl });
    assert.match(await problemsOf(text), /artServerUrl/);
    writeFileSync(path, text);
    assert.equal(await readArtServerUrl(path, undefined), undefined);
  }
  for (const text of ["{", good(), valid.padEnd(MAX_CONFIG_BYTES + 1)]) {
    writeFileSync(path, text);
    assert.equal(await readArtServerUrl(path, undefined), undefined);
  }
});
