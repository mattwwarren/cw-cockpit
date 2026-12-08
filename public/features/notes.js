// Scratch notes: a pane holding a plain markdown editor backed by one file in the notes folder
// (the server, notes.mjs, owns the files). It saves shortly after typing stops, on blur and before
// it is closed; a file changed elsewhere is never overwritten without the operator's say.
// A registered pane kind, opened by the NOTE_NEW_EVENT page event: nothing in the import cycle
// imports this module.

import { getJson, postJson } from "../core/api.js";
import { confirmDialog } from "../core/confirm.js";
import { el, paneButton, reportError } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { NOTE_NEW_EVENT } from "../lib/events.js";
import { KIND_NOTE } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { newNoteName, noteLabel } from "../lib/notes.js";
import { focusPane, removePane } from "./panes.js";
import { activateTab, createTab } from "./tabs.js";

const SAVE_DELAY_MS = 500;
const CLOSE_WAIT_MS = 5000;
const CONFLICT = 409;

const notePanes = () => [...state.panes.values()].filter((p) => p.kind === KIND_NOTE);

/** @param {any} pane */
const isDirty = (pane) => pane.text.value !== pane.saved;

/** The status line, with the buttons that answer it. @param {any} pane @param {string} message */
function say(pane, message, actions = /** @type {[string, () => void][]} */ ([])) {
  pane.status.textContent = message;
  pane.actions.replaceChildren(
    ...actions.map(([label, run]) => {
      const button = el("button", "note-btn", label);
      button.type = "button";
      button.addEventListener("click", () => {
        pane.text.focus();
        run();
      });
      return button;
    }),
  );
}

/**
 * The file this note was saved to is not there, so the editor may hold the only copy. Nothing
 * recreates it unasked.
 * @param {any} pane
 */
function fileGone(pane) {
  Object.assign(pane, { saved: "", version: "", conflict: true });
  const saveAgain = () => {
    // An ordinary save: if the file has come back different, it asks instead of overwriting.
    pane.conflict = false;
    void save(pane);
  };
  say(pane, `Not saved: the file is gone from ${pane.path}.`, [["Save it again", saveAgain]]);
}

/**
 * Takes the file's text, unless the editor holds changes of its own (`replace` overrides that).
 * @param {any} pane
 */
async function load(pane, { replace = false } = {}) {
  try {
    const note = await getJson(`/api/notes/read?name=${encodeURIComponent(pane.sid)}`);
    pane.path = note.path;
    if (!note.version && pane.version && pane.text.value) fileGone(pane);
    else if (replace || !isDirty(pane)) {
      if (pane.text.value !== note.text) pane.text.value = note.text;
      // The editor's own form of it: a textarea turns CRLF into LF, which is not an edit.
      pane.saved = pane.text.value;
      pane.version = note.version;
      pane.conflict = false;
      const empty = pane.fresh ? "Not saved yet: nothing typed." : `Nothing saved at ${note.path}`;
      say(pane, note.version ? `Saved to ${note.path}` : empty);
    }
    pane.text.readOnly = false;
  } catch (e) {
    say(pane, `Could not read the note: ${e.message}`, [["Try again", () => void load(pane, { replace })]]);
  }
}

async function write(pane, force) {
  const text = pane.text.value;
  // An untouched or never-filled note makes no file.
  if (!force && (pane.conflict || text === pane.saved)) return !pane.conflict;
  try {
    const note = await postJson("/api/notes/save", { name: pane.sid, text, version: pane.version, force });
    Object.assign(pane, { saved: text, version: note.version, path: note.path, conflict: false });
    say(pane, isDirty(pane) ? "Unsaved changes" : `Saved to ${note.path}`);
    return true;
  } catch (e) {
    if (e.status === CONFLICT) {
      pane.conflict = true;
      say(pane, "Not saved: the file was changed elsewhere.", [
        ["Keep mine", () => void save(pane, true)],
        ["Load file", () => void load(pane, { replace: true })],
      ]);
    } else say(pane, `Could not save: ${e.message}`, [["Try again", () => void save(pane, force)]]);
    return false;
  }
}

/** One write at a time, in order. @returns {Promise<boolean>} whether the editor's text is on disk */
function save(pane, force = false) {
  clearTimeout(pane.timer);
  pane.queue = pane.queue.then(() => write(pane, force));
  return pane.queue;
}

async function askToClose(pane) {
  // A save that never answers (a stalled mount) must not leave Close or Quit doing nothing.
  await Promise.race([save(pane), new Promise((resolve) => setTimeout(resolve, CLOSE_WAIT_MS))]);
  if (!isDirty(pane)) return true;
  return confirmDialog({
    title: "Close without saving?",
    body: `${pane.label} could not be saved. Closing it discards what is not on disk.`,
    keepLabel: "Keep note",
    confirmLabel: "Discard text",
  });
}

/**
 * Saves, and asks before losing text that could not be: one question however often it is asked.
 * @returns {Promise<boolean>} whether to go on
 */
function confirmClose(pane) {
  pane.closing ??= askToClose(pane).finally(() => {
    pane.closing = null;
  });
  return pane.closing;
}

async function copyAll(pane) {
  try {
    await navigator.clipboard.writeText(pane.text.value);
    pane.copied.textContent = "Copied";
    setTimeout(() => {
      pane.copied.textContent = "";
    }, 2000);
  } catch (e) {
    reportError(`Copy failed: ${e.message}`);
  }
}

/** @param {{ name: string }} spec */
function createNotePane({ name }) {
  const key = paneKey(KIND_NOTE, name);
  const label = noteLabel(name);
  const root = el("div", "pane");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", label);
  const head = el("div", "phead");
  const dot = el("span", "dot");
  const labelEl = el("span", "plabel", label);
  labelEl.title = name;
  const copied = el("span", "note-copied");
  copied.setAttribute("role", "status");
  const copyBtn = el("button", "note-btn note-copy", "Copy all");
  copyBtn.type = "button";
  const moveBtn = paneButton(
    "movebtn",
    "pane actions",
    "Pane actions: move this note to a new tab or another tab's split, or swap it with a neighbour",
    "⋯",
  );
  moveBtn.setAttribute("aria-haspopup", "menu");
  const closeBtn = paneButton("iconbtn-close pclose", "close note", "Close note (the file is kept)", "×");
  head.append(dot, labelEl, copied, copyBtn, moveBtn, closeBtn);
  const text = document.createElement("textarea");
  text.className = "note-text";
  text.spellcheck = false;
  text.placeholder = "Paste or type markdown. It is saved as you go.";
  text.setAttribute("aria-label", `Scratch note, ${label}`);
  const foot = el("div", "note-foot");
  const status = el("p", "note-status");
  status.setAttribute("role", "status");
  const actions = el("div", "note-actions");
  foot.append(status, actions);
  const body = el("div", "pbody note-body");
  body.append(text, foot);
  root.append(head, body);

  /** @type {any} */
  const pane = {
    key,
    kind: KIND_NOTE,
    sid: name,
    label,
    dir: state.launchInfo.notesDir,
    // A terminal opened from here starts in the root, not among the notes.
    launchDir: state.launchInfo.root,
    fresh: false,
    closing: null,
    tab: null,
    node: null,
    el: root,
    dot,
    labelEl,
    body,
    text,
    copied,
    status,
    actions,
    saved: "",
    version: "",
    path: "",
    conflict: false,
    timer: 0,
    queue: Promise.resolve(true),
    mounted: false,
    closed: false,
    focusContent: () => text.focus(),
    confirmClose: () => confirmClose(pane),
    requestClose: async () => {
      if ((await confirmClose(pane)) && !pane.closed) removePane(pane);
    },
    // Every operator close has saved already (confirmClose); this is for a pane taken away otherwise.
    dispose() {
      void save(pane);
    },
  };
  pane.node = { type: "leaf", pane, el: root, parent: null };
  state.panes.set(key, pane);
  text.addEventListener("input", () => {
    clearTimeout(pane.timer);
    if (!pane.conflict) say(pane, "Unsaved changes");
    pane.timer = setTimeout(() => void save(pane), SAVE_DELAY_MS);
  });
  text.addEventListener("blur", () => void save(pane));
  // Picks up an edit made elsewhere (an agent, another editor) when there is nothing to lose here.
  text.addEventListener("focus", () => {
    focusPane(pane, false);
    if (pane.version && !isDirty(pane)) void load(pane);
  });
  root.addEventListener("pointerdown", () => focusPane(pane, false), true);
  copyBtn.addEventListener("click", () => void copyAll(pane));
  closeBtn.addEventListener("click", () => void pane.requestClose());
  // Read-only until the file has answered, so typing cannot race its text. A brand-new note has no
  // file and takes keys at once (openNote).
  text.readOnly = true;
  void load(pane);
  return pane;
}

/** A new note in a tab of its own, with the keyboard in it. */
function openNote() {
  if (!state.launchInfo.shellAccess)
    return reportError("Notes are disabled while the server is bound to a LAN address.");
  const pane = createNotePane({ name: newNoteName(new Date(), new Set(notePanes().map((p) => p.sid))) });
  pane.fresh = true;
  pane.text.readOnly = false;
  activateTab(createTab(pane.node, pane));
}

/** Whether any note holds text that is not on disk. */
export const hasUnsavedNotes = () => notePanes().some(isDirty);

/** Before the app leaves: saves every note, asking about one that cannot be. @returns {Promise<boolean>} */
export async function saveNotesForExit() {
  for (const pane of notePanes()) if (!(await confirmClose(pane))) return false;
  return true;
}

export function initNotes() {
  registerPaneKind(KIND_NOTE, {
    restore: (spec) => createNotePane({ name: spec.id }),
    sourceDecided: () => true,
  });
  window.addEventListener(NOTE_NEW_EVENT, () => openNote());
  // The desktop app asks through exit-request.js; a browser has only this.
  if (!window.CockpitDesktop)
    window.addEventListener("beforeunload", (event) => {
      if (!hasUnsavedNotes()) return;
      for (const pane of notePanes()) void save(pane);
      event.preventDefault();
    });
}
