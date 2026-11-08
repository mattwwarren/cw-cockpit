import assert from "node:assert/strict";
import { test } from "node:test";
import { createStore } from "../public/features/config-editor/state.js";
import { hydrate, removeItem } from "../public/lib/config-doc.js";

const sample = {
  root: "/tmp/ws",
  default: "a",
  launchers: [
    { id: "a", label: "Alpha", command: ["alpha"] },
    { id: "b", label: "Beta", command: ["beta"] },
  ],
};

/** A store with `raw` loaded as an existing, readable file. */
function loaded(raw = sample, { exists = true, recovery = "" } = {}) {
  const store = createStore("launchers");
  store.load(hydrate(raw, "launchers").doc, { path: "/tmp/config.json", exists, recovery });
  return store;
}

/** What sync.js does when Save is clicked: remember what is sent. */
const send = (/** @type {ReturnType<typeof loaded>} */ store) => ({
  text: store.text(),
  doc: structuredClone(store.s.doc),
});

test("saving with no edits in flight leaves the editor clean", () => {
  const store = loaded();
  store.setLabel(/** @type {any} */ (store.s.doc.items[0]), "Renamed");
  assert.equal(store.dirty(), true);
  const sent = send(store);
  store.markSaved(sent.text, sent.doc);
  assert.equal(store.dirty(), false);
  assert.equal(store.s.justSaved, true);
});

test("an edit made while Save is in flight stays unsaved", () => {
  const store = loaded();
  const item = /** @type {any} */ (store.s.doc.items[0]);
  store.setLabel(item, "First");
  const sent = send(store);
  store.setLabel(item, "Second"); // typed while the request is running
  store.markSaved(sent.text, sent.doc);
  assert.equal(store.dirty(), true, "the newer text was never written");
  assert.equal(store.s.justSaved, false);
  store.revert();
  assert.equal(store.s.doc.items[0]?.label, "First", "Revert goes back to what was actually saved");
});

test("a saved item's id stops following its name", () => {
  const store = loaded();
  const item = store.add();
  assert.equal(item.idAuto, true);
  store.setLabel(item, "Tool");
  assert.equal(item.id, "tool");
  const sent = send(store);
  store.markSaved(sent.text, sent.doc);
  assert.equal(item.idAuto, false);
  store.setLabel(item, "Renamed");
  assert.equal(item.id, "tool");
});

test("a missing file is a pristine first run; an unreadable one needs its replacement saved", () => {
  assert.equal(loaded(sample, { exists: false }).dirty(), false);
  assert.equal(loaded(sample, { recovery: "not JSON" }).dirty(), true);
});

test("Revert and load start a new epoch so per-item memory can be dropped", () => {
  const store = loaded();
  const first = store.s.epoch;
  store.revert();
  assert.ok(store.s.epoch > first);
});

test("removeItem with an unknown key removes nothing", () => {
  const { doc } = hydrate(sample, "launchers");
  assert.equal(removeItem(doc, "item-nope", "launchers"), null);
  assert.equal(doc.items.length, 2);
});
