// The preview pane: a read-only, inert view of one workspace file. The server renders it
// (preview.mjs, preview-render.mjs); this module only shows the document it returns.
//
// Inert by construction: the iframe is sandboxed to allow-same-origin and nothing else, so script
// cannot run; the CSP inside the document blocks the network. Do not add allow-scripts or any other
// sandbox token: the pane has no input path to an agent, and this is what keeps it that way.
// The pane has no socket and no terminal. It is registered as a pane kind (core/pane-kinds.js) and
// its header uses the same classes as a terminal pane, so moves, splits and focus work unchanged.

import { q } from "../core/api.js";
import { el, paneButton } from "../core/dom.js";
import { registerPaneKind } from "../core/pane-kinds.js";
import { state } from "../core/state.js";
import { OPEN_FILE_EVENT, PREVIEW_OPEN_EVENT, THEME_CHANGE_EVENT } from "../lib/events.js";
import { KIND_PREVIEW } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { baseName, dirName } from "../lib/preview-links.js";
import { problemText } from "../lib/preview-problems.js";
import { askFile } from "./open-file.js";
import { focusPane, markFocus, removePane } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { insertSplit } from "./splits.js";
import { activateTab, createTab } from "./tabs.js";

const POLL_MS = 2000;

/** @param {HTMLElement} note @param {string} text */
function showNote(note, text) {
  note.textContent = text;
  note.hidden = false;
}

/** @param {any} pane */
function hideNote(pane) {
  pane.note.textContent = "";
  pane.note.hidden = true;
}

/**
 * The frame's document takes the page's explicit theme as its own `data-theme` (preview-render.mjs sets
 * its color-scheme from it); with the system theme it follows the system as before.
 * @param {any} pane
 */
function followTheme(pane) {
  const root = pane.frame.contentDocument?.documentElement;
  if (!root) return;
  const theme = document.documentElement.dataset.theme;
  if (theme) root.dataset.theme = theme;
  else delete root.dataset.theme;
}

/**
 * Attaches the per-document wiring. The iframe reloads whenever it is re-parented (a move, a
 * split), so this runs on every `load`, not once. The listeners live in the parent realm, so
 * `window.open` here is not subject to the iframe's sandbox.
 * @param {any} pane
 */
function wireDocument(pane) {
  const win = pane.frame.contentWindow;
  const doc = pane.frame.contentDocument;
  if (!win || !doc) return;
  followTheme(pane);
  win.scrollTo(0, pane.scroll);
  doc.addEventListener("scroll", () => (pane.scroll = win.scrollY), { passive: true });
  doc.addEventListener("pointerdown", () => focusPane(pane, false));
  doc.addEventListener("click", (event) => {
    const link = /** @type {Element | null} */ (event.target)?.closest?.("a[href]");
    if (!link) return;
    const href = link.getAttribute("href") ?? "";
    if (href.startsWith("#")) return;
    event.preventDefault();
    // Only web links leave the pane. javascript:, data: and relative links open nothing.
    if (/^https?:\/\//i.test(href)) window.open(href, "_blank", "noopener");
  });
  // A key inside the frame never reaches the page's window listeners, so every registered
  // shortcut would die while the preview has focus. Re-dispatch a copy onto the window, and carry a
  // prevented default back to the original, so keyboard.js handles it as it does for a terminal.
  for (const type of ["keydown", "keyup"]) {
    doc.addEventListener(type, (event) => {
      const copy = new KeyboardEvent(type, {
        key: event.key,
        code: event.code,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        repeat: event.repeat,
        bubbles: true,
        cancelable: true,
      });
      window.dispatchEvent(copy);
      if (copy.defaultPrevented) event.preventDefault();
    });
  }
}

async function loadPreview(path, etag = "") {
  try {
    const params = `path=${encodeURIComponent(path)}${etag ? `&etag=${encodeURIComponent(etag)}` : ""}`;
    const r = await fetch(`/api/preview?${params}&${q}`);
    return { ok: r.ok, body: await r.json() };
  } catch {
    return { ok: false, body: { code: "network" } };
  }
}

function display(pane, body) {
  pane.frame.srcdoc = body.html;
  pane.source.textContent = body.source;
  pane.etag = body.etag;
  hideNote(pane);
}

/**
 * Fetches the rendered file. A failure keeps the last good frame and says why; an unchanged file
 * renders nothing.
 * @param {any} pane
 */
async function refresh(pane) {
  if (pane.closed || pane.loading) return;
  pane.loading = true;
  const ctx = { path: pane.sid, root: state.launchInfo.root };
  try {
    const { ok, body } = await loadPreview(pane.sid, pane.etag);
    if (pane.closed) return;
    if (!ok) {
      pane.etag = "";
      showNote(pane.note, problemText(body.code, ctx));
    } else if (body.unchanged) hideNote(pane);
    else display(pane, body);
  } finally {
    pane.loading = false;
  }
}

/** @param {{ path: string, initial?: any }} spec */
export function createPreviewPane({ path, initial }) {
  const key = paneKey(KIND_PREVIEW, path);
  const root = el("div", "pane");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", `Preview of ${path}`);
  const head = el("div", "phead");
  const dot = el("span", "dot");
  const labelEl = el("span", "plabel", baseName(path));
  labelEl.title = path;
  const moveBtn = paneButton(
    "movebtn",
    "pane actions",
    "Pane actions: move this preview to a new tab or another tab's split, or swap it with a neighbour",
    "⋯",
  );
  moveBtn.setAttribute("aria-haspopup", "menu");
  const closeBtn = paneButton("iconbtn-close pclose", "close preview", "Close preview (the file is not changed)", "×");
  const mode = paneButton("preview-mode", "Show source", "Show source", "Source");
  head.append(dot, labelEl, mode, moveBtn, closeBtn);
  const note = el("p", "preview-note");
  note.setAttribute("role", "status");
  note.hidden = true;
  const body = el("div", "pbody");
  const frame = document.createElement("iframe");
  frame.className = "preview-frame";
  frame.tabIndex = 0;
  // The only sandbox token is allow-same-origin. Dropping it would also end script in the frame,
  // but scripts never reach here: the renderer strips them and the CSP forbids them.
  frame.setAttribute("sandbox", "allow-same-origin");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.title = `Preview of ${path}`;
  const source = el("pre", "preview-source");
  source.tabIndex = 0;
  source.hidden = true;
  source.setAttribute("role", "region");
  source.setAttribute("aria-label", `Source of ${path}`);
  body.append(frame, source);
  root.append(head, note, body);

  /** @type {any} */
  const pane = {
    key,
    kind: KIND_PREVIEW,
    sid: path,
    label: baseName(path),
    dir: dirName(path),
    tab: null,
    node: null,
    el: root,
    dot,
    labelEl,
    body,
    frame,
    source,
    note,
    etag: "",
    scroll: 0,
    loading: false,
    mounted: false,
    focusContent: () => (source.hidden ? frame : source).focus(),
    closed: false,
    dispose() {
      frame.srcdoc = "";
    },
  };
  pane.node = { type: "leaf", pane, el: root, parent: null };
  state.panes.set(key, pane);
  frame.addEventListener("load", () => wireDocument(pane));
  mode.addEventListener("click", () => {
    source.hidden = !source.hidden;
    frame.hidden = !source.hidden;
    mode.textContent = source.hidden ? "Source" : "Rendered";
    mode.title = source.hidden ? "Show source" : "Show rendered";
    mode.setAttribute("aria-label", mode.title);
  });
  root.addEventListener("pointerdown", () => focusPane(pane, false), true);
  closeBtn.addEventListener("click", () => removePane(pane));
  if (initial) display(pane, initial);
  else void refresh(pane);
  return pane;
}

/**
 * Opens a preview of `path`, beside `source` when the source has a tab, else in a tab of its own.
 * The source keeps focus; only a repeat open of the same path focuses the existing preview.
 * @param {{ path: string, source?: any, initial?: any }} args
 */
export function openPreview({ path, source, initial }) {
  const existing = state.panes.get(paneKey(KIND_PREVIEW, path));
  if (existing) {
    if (existing.tab) {
      activateTab(existing.tab);
      // focusPane records the change (and repaints the focus marks) only when focus moves.
      focusPane(existing, false);
      existing.focusContent();
    }
    return;
  }
  const pane = createPreviewPane({ path, initial });
  if (source?.tab) {
    insertSplit(source, pane, "row");
    markFocus(source.tab);
    saveLayout();
  } else {
    activateTab(createTab(pane.node, pane));
  }
}

/** Refreshes the previews on screen, every POLL_MS, while the page is visible. */
function poll() {
  if (document.hidden) return;
  for (const pane of state.panes.values()) {
    if (pane.kind === KIND_PREVIEW && pane.tab && pane.tab === state.activeTab) void refresh(pane);
  }
}

/** Registers the kind (so a saved layout restores previews), wires the page event, starts polling. */
export function initPreview() {
  registerPaneKind(KIND_PREVIEW, {
    restore: (spec) => createPreviewPane({ path: spec.id }),
    sourceDecided: () => true,
  });
  window.addEventListener(PREVIEW_OPEN_EVENT, (event) => {
    const { path, source } = /** @type {CustomEvent} */ (event).detail;
    openPreview({ path, source });
  });
  window.addEventListener(THEME_CHANGE_EVENT, () => {
    for (const pane of state.panes.values()) if (pane.kind === KIND_PREVIEW) followTheme(pane);
  });
  window.addEventListener(OPEN_FILE_EVENT, () => askFile(loadPreview, openPreview));
  setInterval(poll, POLL_MS);
}
