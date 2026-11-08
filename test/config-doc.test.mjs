import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCommand, shellQuote } from "../public/lib/command-line.js";
import {
  addItem,
  duplicateItem,
  hydrate,
  moveItem,
  removeItem,
  removeUnsupported,
  setItemId,
  setItemLabel,
  slugifyId,
  toDocument,
  uniqueId,
  unsupportedPaths,
} from "../public/lib/config-doc.js";
import { envProblems, firstProblemTarget, placeProblems, withLocalProblems } from "../public/lib/config-problems.js";

const sample = {
  root: "~/workspace",
  default: "b",
  launchers: [
    { id: "a", label: "Alpha", command: ["alpha"] },
    { id: "b", label: "Beta", command: ["beta", "--x"], env: { K: "v" } },
    { id: "c", command: null },
  ],
};

test("shellQuote leaves plain words alone and quotes the rest", () => {
  assert.equal(shellQuote("--permission-mode"), "--permission-mode");
  assert.equal(shellQuote("hello world"), "'hello world'");
  assert.equal(shellQuote(""), "''");
  assert.equal(shellQuote("it's"), `'it'\\''s'`);
  assert.equal(shellQuote("a;b"), "'a;b'");
});

test("formatCommand joins quoted words; null is the login shell", () => {
  assert.equal(formatCommand(["claude", "--append", "two words"]), "claude --append 'two words'");
  assert.equal(formatCommand(null), "your login shell");
});

test("slugifyId lowercases, replaces, trims and truncates to the id pattern", () => {
  assert.equal(slugifyId("Claude (Bedrock)", "launcher"), "claude-bedrock");
  assert.equal(slugifyId("  --My Tool!  ", "launcher"), "my-tool");
  assert.equal(slugifyId("", "server command"), "server-command");
  assert.equal(slugifyId("日本語", "launcher"), "launcher");
  assert.equal(slugifyId("x".repeat(60), "launcher").length, 31);
});

test("uniqueId appends -2, -3 and keeps within 31 characters", () => {
  assert.equal(uniqueId("claude", new Set(["claude"])), "claude-2");
  assert.equal(uniqueId("claude", new Set(["claude", "claude-2"])), "claude-3");
  const long = "x".repeat(31);
  const next = uniqueId(long, new Set([long]));
  assert.equal(next.length, 31);
  assert.ok(next.endsWith("-2"));
});

test("hydrate then toDocument round-trips a launcher config", () => {
  const { doc, notes } = hydrate(sample, "launchers");
  assert.deepEqual(notes, []);
  assert.deepEqual(toDocument(doc, "launchers"), sample);
});

test("hydrate reports values it replaced and keeps unknown keys until removed", () => {
  const { doc, notes } = hydrate(
    { root: 7, extra: 1, launchers: [{ id: "a", command: "sh -c x", surprise: true }] },
    "launchers",
  );
  assert.ok(notes.includes("root") && notes.includes("launchers[0].command"));
  assert.deepEqual(unsupportedPaths(doc, "launchers"), ["extra", "launchers[0].surprise"]);
  assert.equal(toDocument(doc, "launchers").extra, 1);
  removeUnsupported(doc, "launchers");
  assert.deepEqual(unsupportedPaths(doc, "launchers"), []);
});

test("server configs keep $schema, path, and refuse login shells", () => {
  const raw = { $schema: "./s.json", root: "~/w", servers: [{ id: "dev", path: "app", command: ["pnpm", "dev"] }] };
  const { doc, notes } = hydrate(raw, "servers");
  assert.deepEqual(notes, []);
  assert.deepEqual(unsupportedPaths(doc, "servers"), []);
  assert.deepEqual(toDocument(doc, "servers"), raw);
  const shell = hydrate({ servers: [{ id: "x", command: null }] }, "servers");
  assert.ok(shell.notes.includes("servers[0].command"));
});

test("empty label, path and env are left out of the saved item", () => {
  const { doc } = hydrate({ launchers: [{ id: "a", label: "", command: ["a"], env: {} }] }, "launchers");
  assert.deepEqual(toDocument(doc, "launchers").launchers, [{ id: "a", command: ["a"] }]);
});

test("addItem derives a unique id and label from the name", () => {
  const { doc } = hydrate(sample, "launchers");
  const first = addItem(doc, "launchers");
  const second = addItem(doc, "launchers");
  assert.deepEqual([first.label, first.id], ["New launcher", "new-launcher"]);
  assert.deepEqual([second.label, second.id], ["New launcher 2", "new-launcher-2"]);
  const preset = addItem(doc, "launchers", { id: "a", label: "Alpha", menu: "Alpha", command: ["alpha"] });
  assert.equal(preset.id, "a-2");
  assert.equal(preset.label, "Alpha 2");
  assert.equal(doc.default, "b");
});

test("addItem makes the first item the default", () => {
  const { doc } = hydrate({ launchers: [] }, "launchers");
  const item = addItem(doc, "launchers");
  assert.equal(doc.default, item.id);
});

test("duplicateItem inserts after the original with a derived name and a unique id", () => {
  const { doc } = hydrate(sample, "launchers");
  const copy = duplicateItem(doc, doc.items[0].key, "launchers");
  assert.deepEqual(
    doc.items.map((i) => i.id),
    ["a", "alpha-copy", "b", "c"],
  );
  assert.equal(copy.label, "Alpha copy");
  assert.notEqual(copy.key, doc.items[0].key);
  copy.command?.push("changed");
  assert.deepEqual(doc.items[0].command, ["alpha"]);
});

test("removeItem reassigns the default to the first remaining item", () => {
  const { doc } = hydrate(sample, "launchers");
  const out = removeItem(doc, doc.items[1].key, "launchers");
  assert.equal(out?.newDefault?.id, "a");
  assert.equal(doc.default, "a");
  const again = removeItem(doc, doc.items[1].key, "launchers");
  assert.equal(again?.newDefault, null);
});

test("moveItem swaps neighbours and stops at the ends", () => {
  const { doc } = hydrate(sample, "launchers");
  assert.equal(moveItem(doc, doc.items[0].key, -1), false);
  assert.equal(moveItem(doc, doc.items[0].key, 1), true);
  assert.deepEqual(
    doc.items.map((i) => i.id),
    ["b", "a", "c"],
  );
  assert.equal(moveItem(doc, doc.items[2].key, 1), false);
});

test("editing the id of the default launcher moves the default with it", () => {
  const { doc } = hydrate(sample, "launchers");
  setItemId(doc, doc.items[1], "beta");
  assert.equal(doc.default, "beta");
  assert.equal(doc.items[1].idAuto, false);
});

test("an id derived from the name follows renames until it is edited by hand", () => {
  const { doc } = hydrate(sample, "launchers");
  const item = addItem(doc, "launchers");
  setItemLabel(doc, item, "My Tool", "launchers");
  assert.equal(item.id, "my-tool");
  setItemId(doc, item, "custom");
  setItemLabel(doc, item, "Other", "launchers");
  assert.equal(item.id, "custom");
  setItemLabel(doc, doc.items[0], "Renamed", "launchers");
  assert.equal(doc.items[0].id, "a");
});

test("envProblems flags blank names with values, bad names and repeats", () => {
  assert.deepEqual(envProblems([{ name: "OK", value: "1" }]), []);
  assert.equal(envProblems([{ name: "", value: "x" }]).length, 1);
  assert.equal(envProblems([{ name: "", value: "" }]).length, 0);
  assert.match(envProblems([{ name: "1BAD", value: "" }])[0], /not a valid variable name/);
  assert.match(
    envProblems([
      { name: "A", value: "" },
      { name: "A", value: "" },
    ])[0],
    /more than once/,
  );
});

test("placeProblems puts each message on its item and field", () => {
  const { doc } = hydrate(sample, "launchers");
  const problems = placeProblems(
    [
      'launchers[2].command must be null (login shell) or a non-empty argv array of strings, never a shell string; "c" skipped',
      'launchers[1].id "b" is a duplicate; skipped',
      "launchers[0].id must match /^[a-z0-9][a-z0-9_-]{0,30}$/; skipped",
      'default "zzz" is not a configured launcher; using "a"',
      "root /nope does not exist",
      'unknown key "lauchers"',
    ],
    doc,
    "launchers",
  );
  assert.deepEqual(problems.items[doc.items[2].key], { command: ["Enter the program to run."] });
  assert.deepEqual(problems.items[doc.items[1].key], { id: ["Another entry already uses this ID."] });
  assert.match(problems.items[doc.items[0].key].id[0], /lowercase letters/);
  assert.deepEqual(problems.general.default, ['"zzz" is not a configured launcher']);
  assert.deepEqual(problems.general.root, ["/nope does not exist"]);
  assert.deepEqual(problems.general.other, ['Unknown key "lauchers"']);
  assert.equal(problems.count, 6);
  assert.equal(firstProblemTarget(problems, doc), doc.items[0].key);
});

test("placeProblems reads a server command's inner launchers[0] problems", () => {
  const { doc } = hydrate(
    {
      servers: [
        { id: "a", command: ["x"] },
        { id: "b", command: ["y"] },
      ],
    },
    "servers",
  );
  const problems = placeProblems(
    [
      "servers[1]: launchers[0].command[0] is the program and may not contain '='; \"b\" skipped",
      "servers[0].path: path escapes the workspace root",
    ],
    doc,
    "servers",
  );
  assert.deepEqual(problems.items[doc.items[1].key], { command: ["The program name cannot contain “=”."] });
  assert.deepEqual(problems.items[doc.items[0].key], { path: ["Path escapes the workspace root"] });
});

test("withLocalProblems adds env row problems to the count", () => {
  const { doc } = hydrate(sample, "launchers");
  doc.items[0].env.push({ name: "9x", value: "" });
  const problems = withLocalProblems(placeProblems([], doc, "launchers"), doc);
  assert.equal(problems.count, 1);
  assert.equal(firstProblemTarget(problems, doc), doc.items[0].key);
});
