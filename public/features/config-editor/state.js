// The config editor's state: the document being edited, what is selected, and what the server said
// about it. Everything the list, the form and the footer show is derived from here; they listen for
// topics and redraw themselves. No DOM and no network (sync.js does the talking).
import {
  addItem,
  displayName,
  duplicateItem,
  MODES,
  moveItem,
  removeItem,
  removeUnsupported,
  setItemId,
  setItemLabel,
  toText,
  unsupportedPaths,
} from "../../lib/config-doc.js";
import { FALLBACK_HINTS } from "../../lib/config-hints.js";
import { firstProblemTarget, noProblems, placeProblems, withLocalProblems } from "../../lib/config-problems.js";
import { deletePath, setPath, setSettingText, settingFields, settingsLayout } from "../../lib/config-schema.js";

export const GENERAL = "general";

/**
 * Topics: "list" (the list's content), "detail" (the selected item's form must be rebuilt),
 * "meta" (title, banner and footer), "view" (list or form shown when stacked), "change" (the
 * document changed: validate again).
 * @typedef {"list" | "detail" | "meta" | "view" | "change"} Topic
 */

/** @param {import("../../lib/config-doc.js").ModeName} modeName */
export function createEditorState(modeName) {
  const mode = MODES[modeName];
  /** @type {Set<(topic: Topic) => void>} */
  const listeners = new Set();
  /** @param {...Topic} topics */
  const emit = (...topics) => {
    for (const topic of topics) for (const listener of listeners) listener(topic);
  };

  const s = {
    modeName,
    mode,
    /** @type {"loading" | "ready" | "blocked"} */
    status: "loading",
    message: "", // why the editor is blocked
    path: "",
    exists: true,
    /** @type {import("../../lib/config-doc.js").Doc} */
    doc: { root: "", default: "", items: [], settings: {}, extras: {} },
    /** @type {Map<string, string>} */
    argumentDrafts: new Map(),
    /** @type {Map<string, string>} */
    argumentErrors: new Map(),
    /** @type {import("../../lib/config-doc.js").Doc} */
    baselineDoc: { root: "", default: "", items: [], settings: {}, extras: {} },
    baselineText: "",
    forceDirty: false, // an unreadable file was replaced by defaults: saving is meaningful even if nothing was edited
    epoch: 0, // bumped when the document is replaced wholesale (load, Revert)
    recovery: "", // what was replaced by defaults when the file was read
    selected: GENERAL,
    view: /** @type {"list" | "detail"} */ ("list"),
    removing: false, // the inline "Remove X?" question is showing
    notice: "", // e.g. the default launcher changed because its launcher was removed
    advancedOpen: false,
    keybindingsOpen: false,
    /** @type {"checking" | "pending" | "valid" | "invalid" | "offline"} */
    validity: "checking",
    /** @type {string[]} */
    serverProblems: [],
    problems: noProblems(),
    saving: false,
    saveError: "",
    offline: "", // why validation could not run
    hints: FALLBACK_HINTS, // hint text of the hand-written fields; replaced by the server's schema descriptions on load
    /** @type {import("../../lib/config-schema.js").LayoutEntry[]} */
    layout: [], // what the schema says General holds, in order (lib/config-schema.js)
    /** @type {import("../../lib/config-schema.js").SettingField[]} */
    fields: [], // the generic settings among them
    /** @type {string[]} */
    customPaths: [], // the paths of those with a widget of their own (CUSTOM_EDITORS)
    /** @type {import("../../lib/lan.js").LanInterface[]} */
    lanInterfaces: [], // this computer's live interfaces (sent by the server)
    lanManage: false, // whether this page may change the LAN settings; if not, the list above was withheld
    /** @type {Record<string, { env: string, value: string }>} */
    overrides: {}, // settings an environment variable is overriding now, by path (sent by the server)
    justSaved: false,
  };

  const text = () => toText(s.doc, modeName);
  const dirty = () =>
    s.forceDirty ||
    s.doc.items.some((item) => item.command !== null && s.argumentErrors.has(item.key)) ||
    text() !== s.baselineText;
  /** @returns {import("../../lib/config-doc.js").Item | null} */
  const selectedItem = () => s.doc.items.find((i) => i.key === s.selected) ?? null;
  const unsupported = () => unsupportedPaths(s.doc, modeName, s.fields, s.customPaths);
  const recomputeProblems = () => {
    s.problems = withLocalProblems(
      placeProblems(s.serverProblems, s.doc, modeName, [...s.fields.map((f) => f.path), ...s.customPaths]),
      s.doc,
      s.argumentErrors,
    );
  };

  /** The document changed in a way that moves problems between items (add, remove, reorder). */
  const structural = () => {
    s.serverProblems = [];
    s.justSaved = false;
    s.saveError = "";
    s.validity = "pending";
    recomputeProblems();
    emit("list", "detail", "meta", "change");
  };

  /** An edit that does not move problems around: re-validate after a pause. @param {boolean} [rename] the list shows a changed name */
  const edited = (rename = false) => {
    s.justSaved = false;
    s.saveError = "";
    s.validity = "pending";
    recomputeProblems();
    emit("meta", "change");
    if (rename) emit("list");
  };

  return {
    s,
    text,
    dirty,
    selectedItem,
    unsupported,
    canSave: () => s.status === "ready" && !s.saving && dirty() && s.validity === "valid",
    /** @param {(topic: Topic) => void} listener */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit,

    /** Starts editing a loaded document. Everything from `schema` on is what the server sent with it. @param {import("../../lib/config-doc.js").Doc} doc */
    load(
      doc,
      {
        path,
        exists,
        recovery,
        hints = FALLBACK_HINTS,
        schema = null,
        overrides = {},
        lanInterfaces = /** @type {import("../../lib/lan.js").LanInterface[]} */ ([]),
        lanManage = false,
      },
    ) {
      s.doc = doc;
      s.layout = settingsLayout(schema);
      s.fields = settingFields(schema);
      s.customPaths = s.layout.flatMap((entry) => (entry.kind === "custom" ? [entry.path] : []));
      s.lanInterfaces = lanInterfaces;
      s.lanManage = lanManage;
      s.overrides = overrides;
      s.argumentDrafts.clear();
      s.argumentErrors.clear();
      s.hints = hints;
      s.baselineDoc = structuredClone(doc);
      s.baselineText = text();
      s.path = path;
      s.exists = exists;
      s.recovery = recovery;
      s.forceDirty = !!recovery; // a merely missing file is a pristine first run, not an unsaved change
      s.epoch++;
      s.status = "ready";
      s.selected = doc.items.find((i) => i.id === doc.default)?.key ?? doc.items[0]?.key ?? GENERAL;
      recomputeProblems();
      emit("list", "detail", "meta", "change");
    },
    /** @param {string} message */
    block(message) {
      s.status = "blocked";
      s.message = message;
      emit("meta");
    },

    /** @param {string} key an item key or GENERAL */
    select(key, { showForm = false } = {}) {
      if (key !== GENERAL && !s.doc.items.some((i) => i.key === key)) return;
      s.selected = key;
      s.removing = false;
      if (showForm) s.view = "detail";
      emit("list", "detail", "view");
    },
    /** @param {"list" | "detail"} view */
    showView(view) {
      s.view = view;
      emit("view");
    },

    /** @param {import("../../lib/config-doc.js").Preset | null} [preset] */
    add(preset = null) {
      const item = addItem(s.doc, modeName, preset);
      s.notice = "";
      s.removing = false;
      s.selected = item.key;
      s.view = "detail";
      structural();
      emit("view");
      return item;
    },
    duplicate() {
      const copy = s.selected === GENERAL ? null : duplicateItem(s.doc, s.selected, modeName);
      if (!copy) return null;
      s.notice = "";
      s.selected = copy.key;
      s.view = "detail";
      structural();
      emit("view");
      return copy;
    },
    requestRemove() {
      s.removing = true;
      emit("list");
    },
    cancelRemove() {
      s.removing = false;
      emit("list");
    },
    /** Removes the selected item and selects its neighbour. */
    confirmRemove() {
      const item = selectedItem();
      if (!item || s.doc.items.length <= mode.minItems) return;
      const result = removeItem(s.doc, item.key, modeName);
      s.removing = false;
      s.notice = result?.newDefault ? `Default ${mode.noun} is now ${displayName(result.newDefault)}.` : "";
      const next = s.doc.items[Math.min(result?.index ?? 0, s.doc.items.length - 1)];
      s.selected = next?.key ?? GENERAL;
      s.view = "list";
      structural();
      emit("view");
    },
    /** @param {number} delta  -1 up, +1 down */
    move(delta) {
      if (s.selected === GENERAL || !moveItem(s.doc, s.selected, delta)) return false;
      s.notice = "";
      structural();
      return true;
    },

    edited,
    /** Plain text edit of one value (the root, an item's directory). @param {Record<string, any>} target @param {string} key @param {string} value */
    setField(target, key, value) {
      target[key] = value;
      edited();
    },
    /** The exact input text, retained if the current selection changes. @param {import("../../lib/config-doc.js").Item} item @param {string} fallback */
    argumentText(item, fallback) {
      return s.argumentDrafts.get(item.key) ?? fallback;
    },
    /** @param {import("../../lib/config-doc.js").Item} item @param {string} text @param {string[] | null} args null means the text did not parse @param {string} [error] */
    setArguments(item, text, args, error = "") {
      s.argumentDrafts.set(item.key, text);
      if (args === null) {
        s.argumentErrors.set(item.key, error || "Check the argument quoting.");
      } else {
        s.argumentErrors.delete(item.key);
        if (item.command !== null) item.command = [item.command[0] ?? "", ...args];
      }
      edited();
    },
    /** @param {import("../../lib/config-doc.js").Item} item @param {string} label */
    setLabel(item, label) {
      setItemLabel(s.doc, item, label, modeName);
      edited(true);
    },
    /** @param {import("../../lib/config-doc.js").Item} item @param {string} id */
    setId(item, id) {
      setItemId(s.doc, item, id);
      edited(true);
    },
    /** @param {string} id */
    setDefault(id) {
      s.doc.default = id;
      s.notice = "";
      edited(true);
    },
    /** One of the schema's settings, from the text typed or the option chosen. @param {import("../../lib/config-schema.js").SettingField} field @param {string} text */
    setSetting(field, text) {
      setSettingText(s.doc, field, text);
      edited();
    },
    /** The shortcut overrides (lib/keybinding-edit.js makes the new block). Emptied again, a block the file never had goes away. @param {Record<string, unknown>} block */
    setKeybindings(block) {
      if (Object.keys(block).length === 0 && s.baselineDoc.keybindings === undefined) delete s.doc.keybindings;
      else s.doc.keybindings = block;
      edited();
    },
    /** A setting with a widget of its own, inside a group; undefined removes it. @param {string} path @param {unknown} value */
    setCustom(path, value) {
      if (value === undefined) deletePath(s.doc.settings, path);
      else {
        // As for a typed setting: it replaces a group that was not an object.
        delete s.doc.extras[path.split(".")[0] ?? ""];
        setPath(s.doc.settings, path, value);
      }
      edited();
    },

    revert() {
      s.doc = structuredClone(s.baselineDoc);
      s.argumentDrafts.clear();
      s.argumentErrors.clear();
      s.epoch++;
      s.notice = "";
      if (s.selected !== GENERAL && !s.doc.items.some((i) => i.key === s.selected)) s.selected = GENERAL;
      structural();
    },
    dropUnsupported() {
      removeUnsupported(s.doc, modeName, s.fields, s.customPaths);
      s.forceDirty = true;
      structural();
    },
    /** What "N problems" should open. */
    firstProblem: () => firstProblemTarget(s.problems, s.doc),

    /** The server's verdict on `text()`. @param {string[]} problems @param {boolean} ok */
    setVerdict(problems, ok) {
      s.serverProblems = problems;
      recomputeProblems();
      s.validity = ok && s.problems.count === 0 ? "valid" : "invalid";
      emit("meta", "list");
    },
    /** Local problems alone are enough to refuse; no need to ask the server. */
    setLocalVerdict() {
      s.serverProblems = [];
      recomputeProblems();
      s.validity = "invalid";
      emit("meta", "list");
    },
    /** @param {"checking" | "offline"} validity @param {string} [message] */
    setValidity(validity, message = "") {
      s.validity = validity;
      s.offline = message;
      emit("meta");
    },
    /**
     * A save went through: what was SENT is now what is on disk. Edits made while it was in flight
     * stay unsaved, so the baseline is the sent text and document, never the current ones.
     * Ids are fixed once saved: they stop following the name.
     * @param {string} sentText @param {import("../../lib/config-doc.js").Doc} sentDoc
     */
    markSaved(sentText, sentDoc) {
      const sent = new Set(sentDoc.items.map((i) => i.key));
      for (const item of [...s.doc.items, ...sentDoc.items]) if (sent.has(item.key)) item.idAuto = false;
      s.baselineDoc = sentDoc;
      s.baselineText = sentText;
      s.forceDirty = false;
      s.exists = true;
      s.recovery = "";
      s.saving = false;
      s.justSaved = !dirty();
      emit("meta");
    },
    /** @param {boolean} saving @param {string} [error] */
    setSaving(saving, error = "") {
      s.saving = saving;
      s.saveError = error;
      emit("meta");
    },
  };
}
