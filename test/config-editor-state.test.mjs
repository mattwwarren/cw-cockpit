import assert from "node:assert/strict";
import { test } from "node:test";
import { createEditorState } from "../public/features/config-editor/state.js";
import { hydrate, removeItem } from "../public/lib/config-doc.js";

const sample = {
  root: "/tmp/ws",
  default: "a",
  launchers: [
    { id: "a", label: "Alpha", command: ["alpha"] },
    { id: "b", label: "Beta", command: ["beta"] },
  ],
};

/** An editor state with `raw` loaded as an existing, readable file. */
function loaded(raw = sample, { exists = true, recovery = "" } = {}) {
  const editor = createEditorState("launchers");
  editor.load(hydrate(raw, "launchers").doc, { path: "/tmp/config.json", exists, recovery });
  return editor;
}

/** What sync.js does when Save is clicked: remember what is sent. */
const send = (/** @type {ReturnType<typeof loaded>} */ editor) => ({
  text: editor.text(),
  doc: structuredClone(editor.s.doc),
});

test("saving with no edits in flight leaves the editor clean", () => {
  const editor = loaded();
  editor.setLabel(/** @type {any} */ (editor.s.doc.items[0]), "Renamed");
  assert.equal(editor.dirty(), true);
  const sent = send(editor);
  editor.markSaved(sent.text, sent.doc);
  assert.equal(editor.dirty(), false);
  assert.equal(editor.s.justSaved, true);
});

test("an edit made while Save is in flight stays unsaved", () => {
  const editor = loaded();
  const item = /** @type {any} */ (editor.s.doc.items[0]);
  editor.setLabel(item, "First");
  const sent = send(editor);
  editor.setLabel(item, "Second"); // typed while the request is running
  editor.markSaved(sent.text, sent.doc);
  assert.equal(editor.dirty(), true, "the newer text was never written");
  assert.equal(editor.s.justSaved, false);
  editor.revert();
  assert.equal(editor.s.doc.items[0]?.label, "First", "Revert goes back to what was actually saved");
});

test("an unfinished argument draft stays visible, dirty and invalid without changing argv", () => {
  const editor = loaded();
  const item = /** @type {any} */ (editor.s.doc.items[0]);
  editor.setArguments(item, "--name 'unfinished", null, "Close the single quote.");
  assert.equal(editor.argumentText(item, "fallback"), "--name 'unfinished");
  assert.deepEqual(item.command, ["alpha"], "invalid text does not replace the last parseable command");
  assert.equal(editor.dirty(), true);
  assert.equal(editor.s.problems.items[item.key]?.arguments?.[0], "Close the single quote.");
  assert.equal(editor.s.problems.count, 1);
  assert.equal(editor.canSave(), false);

  editor.setArguments(item, "--name finished", ["--name", "finished"]);
  editor.setVerdict([], true);
  assert.deepEqual(item.command, ["alpha", "--name", "finished"]);
  assert.equal(editor.s.problems.count, 0);
  assert.equal(editor.canSave(), true);
});

test("a saved item's id stops following its name", () => {
  const editor = loaded();
  const item = editor.add();
  assert.equal(item.idAuto, true);
  editor.setLabel(item, "Tool");
  assert.equal(item.id, "tool");
  const sent = send(editor);
  editor.markSaved(sent.text, sent.doc);
  assert.equal(item.idAuto, false);
  editor.setLabel(item, "Renamed");
  assert.equal(item.id, "tool");
});

test("a missing file is a pristine first run; an unreadable one needs its replacement saved", () => {
  assert.equal(loaded(sample, { exists: false }).dirty(), false);
  assert.equal(loaded(sample, { recovery: "not JSON" }).dirty(), true);
});

test("Revert and load start a new epoch so per-item memory can be dropped", () => {
  const editor = loaded();
  const first = editor.s.epoch;
  editor.revert();
  assert.ok(editor.s.epoch > first);
});

test("removeItem with an unknown key removes nothing", () => {
  const { doc } = hydrate(sample, "launchers");
  assert.equal(removeItem(doc, "item-nope", "launchers"), null);
  assert.equal(doc.items.length, 2);
});

test("Revert restores the keybindings block, and an edit to it is an unsaved change", () => {
  const keybindings = { "new-note": { linux: "Control+Alt+K" }, "close-tab": null };
  const editor = loaded({ ...sample, keybindings });
  assert.equal(editor.dirty(), false);
  /** @type {any} */ (editor.s.doc.keybindings)["new-note"].linux = "Control+Alt+J";
  assert.equal(editor.dirty(), true);
  editor.revert();
  assert.deepEqual(editor.s.doc.keybindings, keybindings);
  assert.equal(editor.dirty(), false);
});

test("a save keeps the keybindings block in the baseline Revert goes back to", () => {
  const editor = loaded({ ...sample, keybindings: { "close-tab": null } });
  editor.s.doc.keybindings = { "new-note": null };
  const sent = send(editor);
  editor.markSaved(sent.text, sent.doc);
  assert.equal(editor.dirty(), false);
  editor.s.doc.keybindings = {};
  editor.revert();
  assert.deepEqual(editor.s.doc.keybindings, { "new-note": null });
});

test("the effective bindings the server sent are kept for the form; none sent is an empty map", () => {
  assert.deepEqual(loaded().s.effectiveBindings, {});
  const editor = createEditorState("launchers");
  const effectiveBindings = { "new-tab": { linux: "Control+Alt+K", mac: "" } };
  const { doc } = hydrate(sample, "launchers");
  editor.load(doc, { path: "/tmp/config.json", exists: true, recovery: "", effectiveBindings });
  assert.deepEqual(editor.s.effectiveBindings, effectiveBindings);
});
