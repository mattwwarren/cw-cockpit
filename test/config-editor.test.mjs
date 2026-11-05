import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  defaultConfigText,
  MAX_CONFIG_BYTES,
  readEditorState,
  saveConfigText,
  validateConfigText,
} from "../config-editor.mjs";
import { RequestError } from "../launcher.mjs";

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

test("save: keeps exactly one .bak of the previous file", async () => {
  const p = path("backup");
  await saveConfigText(p, good({ default: "terminal" }), { home });
  await saveConfigText(p, good(), { home });
  assert.equal(readFileSync(`${p}.bak`, "utf8"), `${good({ default: "terminal" })}\n`);
  await saveConfigText(p, good({ launchers: [{ id: "z", command: null }] }), { home });
  assert.equal(readFileSync(`${p}.bak`, "utf8"), `${good()}\n`, "the .bak is replaced, not accumulated");
  assert.deepEqual(readdirSync(join(p, "..")).sort(), ["config.json", "config.json.bak"]);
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

test("read: a file larger than the editor accepts is a clear 413, not a truncated edit", async () => {
  const p = path("huge");
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, "x".repeat(MAX_CONFIG_BYTES + 1));
  await assert.rejects(readEditorState(p), (err) => err instanceof RequestError && err.status === 413);
});
