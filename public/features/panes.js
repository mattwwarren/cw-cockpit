// One terminal pane: its DOM, its xterm, its WebSocket, and how it is focused and removed.
import { ptyUrl } from "../core/api.js";
import { el, focusBody, icon, paneButton, reportError, serverDrawer, serverStart } from "../core/dom.js";
import { onMonoFontLate } from "../core/fonts.js";
import { state } from "../core/state.js";
import { dirOf } from "../core/workspace.js";
import { PANE_CONNECTION_EVENT, PANE_DISPOSED_EVENT, PREVIEW_OPEN_EVENT, RESUME_REQUEST_EVENT } from "../lib/events.js";
import { createInputBuffer } from "../lib/input-buffer.js";
import { leavesOf, paneKey } from "../lib/layout.js";
import { clipboardWrite } from "../lib/osc52.js";
import { findPreviewLinks } from "../lib/preview-links.js";
import { endedText } from "../lib/resume.js";
import { shortCwd } from "../lib/sessions.js";
import { matchShortcut } from "../lib/shortcuts.js";
import { isNewlineKey, NEWLINE_INPUT } from "../lib/terminal-keys.js";
import { wireSplitButton } from "./launch.js";
import { saveLayout } from "./persistence.js";
import { invalidateRail } from "./rail.js";
import { relaunchServer, renderServers, saveServers, serverPanes } from "./servers.js";
import { detachLeaf } from "./splits.js";
import { closeTab, refreshTab } from "./tabs.js";

/**
 * A work terminal's session ended with its tmux server (`ended`: the pane stays, its banner offers
 * to start it again; features/resume.js handles the press), or runs again (null: it attaches).
 * @param {any} pane @param {import("../lib/resume.js").EndedTerminal | null} ended
 */
export function setEnded(pane, ended) {
  pane.ended = ended;
  if (ended) {
    pane.input.clear();
    showBanner(pane, endedText(ended));
    window.dispatchEvent(new CustomEvent(PANE_CONNECTION_EVENT, { detail: { pane, connected: false } }));
  } else if (pane.mounted && !pane.closed) connect(pane);
}

/** Shows `text` on the pane's contextual recovery button. */
export function showBanner(pane, text) {
  pane.banner.textContent = text;
  pane.banner.classList.add("show");
}

/** Sends keystrokes to the pane's session. @returns {boolean} whether its socket was open to take them */
export function sendInput(pane, data) {
  const socket = pane.ws;
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify({ type: "input", data }));
  return true;
}

function connect(pane) {
  const ws = new WebSocket(ptyUrl(pane));
  ws.binaryType = "arraybuffer";
  let opened = false;
  // Swap before closing so stale socket callbacks cannot affect the replacement pane.
  const prev = pane.ws;
  pane.ws = ws;
  prev?.close();
  // Input buffered for a socket that never opened is not for this one (it would replay stale text).
  pane.input.clear();
  pane.banner.classList.remove("show");
  // Keystrokes typed while this socket was connecting go out, in order, the moment it opens.
  ws.addEventListener("open", () => {
    if (pane.closed || pane.ws !== ws) return;
    opened = true;
    window.dispatchEvent(new CustomEvent(PANE_CONNECTION_EVENT, { detail: { pane, connected: true } }));
    // A gapped stream is dropped whole; the banner already told the operator input was lost.
    if (pane.input.overflowed) return pane.input.clear();
    pane.banner.classList.remove("show");
    for (const data of pane.input.drain()) sendInput(pane, data);
  });
  ws.addEventListener("message", (ev) => {
    if (pane.closed || pane.ws !== ws) return;
    if (typeof ev.data === "string") {
      const msg = JSON.parse(ev.data);
      if (msg.type === "exit") {
        if (pane.server) {
          pane.serverExited = true;
          showBanner(pane, `Server exited (exit ${msg.code}). Relaunch server.`);
          if (pane.el.contains(document.activeElement)) pane.banner.focus();
        } else if (msg.serverGone) setEnded(pane, { name: pane.sid, dir: pane.dir, label: pane.label, claude: false });
        else removePane(pane);
      }
      return;
    }
    pane.term.write(new Uint8Array(ev.data));
  });
  ws.addEventListener("close", () => {
    if (pane.ws !== ws) return;
    connectionLost(pane, ws, opened);
  });
  ws.addEventListener("error", () => connectionLost(pane, ws, opened));
}

function connectionLost(pane, ws, opened) {
  if (pane.closed || pane.ws !== ws || pane.connectionFailureShown) return;
  pane.connectionFailureShown = true;
  pane.input.clear();
  window.dispatchEvent(new CustomEvent(PANE_CONNECTION_EVENT, { detail: { pane, connected: false } }));
  if (pane.ended || pane.serverExited || (!pane.expectedSessionId && pane.banner.classList.contains("show"))) return;
  const text = pane.expectedSessionId
    ? opened
      ? "Claude connection closed. Select to reattach."
      : "Could not connect to this Claude session. Select to reattach, or close this pane and reopen the session from the Squad board or rail."
    : "connection closed. Tap here to reattach.";
  showBanner(pane, text);
  if (pane.el.contains(document.activeElement)) pane.banner.focus();
}

// The bundled face arrived after boot gave up waiting for it: terminals already open measured their
// cell against the fallback. xterm measures again only when the option changes, so change it and
// change it back, then fit to the new cell.
onMonoFontLate(() => {
  for (const pane of state.panes.values()) {
    if (!pane.mounted) continue;
    const family = pane.term.options.fontFamily;
    pane.term.options.fontFamily = "sans-serif"; // any other value: only a change makes xterm measure
    pane.term.options.fontFamily = family;
    pane.fit.fit();
  }
});

// Open xterm + attach once the pane has a real size (a pane in a background
// tab has none until that tab is shown, so its terminal is created lazily).
function mountPane(pane) {
  pane.mounted = true;
  pane.term.open(pane.host);
  // WebGL renderer: the default DOM renderer chokes on a TUI that redraws
  // constantly, worst on phones. Fall back if the GPU says no. data-renderer records which one
  // each pane ended on (and a lost context), for live diagnosis over COCKPIT_REMOTE_DEBUG_PORT:
  // a pane on the DOM renderer keeps its whole screen as DOM nodes.
  try {
    const gl = new WebglAddon.WebglAddon();
    gl.onContextLoss(() => {
      gl.dispose();
      pane.host.dataset.renderer = "dom-context-lost";
    });
    pane.term.loadAddon(gl);
    pane.host.dataset.renderer = "webgl";
  } catch {
    pane.host.dataset.renderer = "dom"; // stay on the DOM renderer
  }
  pane.fit.fit();
  pane.term.textarea?.addEventListener("focus", () => focusPane(pane, false));
  if (pane.ended) showBanner(pane, endedText(pane.ended));
  else connect(pane);
  if (pane.tab === state.activeTab && pane.tab?.focus === pane) pane.term.focus();
  if (pane.server && pane.focusWhenMounted && serverDrawer.open && state.serverFocus === pane) {
    pane.focusWhenMounted = false;
    pane.term.focus();
  }
}

/**
 * The preview link under a click on this pane's terminal, or null. The cell is found from the
 * screen's box and the terminal's grid; the line is the buffer row under it (the viewport's top
 * plus the row), read as one row of text.
 * @param {any} term
 * @param {{ dir: string }} pane
 * @param {MouseEvent} event
 */
function previewLinkAt(term, pane, event) {
  const screen = term.element?.querySelector(".xterm-screen");
  if (!screen) return null;
  const box = screen.getBoundingClientRect();
  if (!box.width || !box.height) return null;
  const col = Math.min(term.cols - 1, Math.floor(((event.clientX - box.left) / box.width) * term.cols));
  const viewRow = Math.min(term.rows - 1, Math.floor(((event.clientY - box.top) / box.height) * term.rows));
  const buffer = term.buffer.active;
  const line = buffer.getLine(buffer.viewportY + viewRow)?.translateToString(true) ?? "";
  return findPreviewLinks(line, pane.dir).find((link) => col >= link.start && col < link.end) ?? null;
}

/** @param {{ kind: string, id: string, label?: string, dot?: string, dir?: string, ended?: object, expectedSessionId?: string }} spec */
export function createPane({ kind, id, label, dot, dir, ended, expectedSessionId }) {
  const key = paneKey(kind, id);
  const labelText = label ?? id;
  const root = el("div", "pane");
  root.setAttribute("role", "group");
  root.setAttribute("aria-label", labelText);
  const head = el("div", "phead");
  const dotEl = el("span", `dot ${dot ?? ""}`);
  const labelEl = el("span", "plabel", labelText);
  const splitR = paneButton(
    "splitbtn",
    "split right",
    "Split right: new terminal in this directory (shift-click, right-click or long-press to choose a launcher)",
    icon("row"),
  );
  const splitD = paneButton(
    "splitbtn",
    "split down",
    "Split down: new terminal in this directory (shift-click, right-click or long-press to choose a launcher)",
    icon("col"),
  );
  const closeBtn = paneButton(
    "iconbtn-close pclose",
    "close pane",
    "Close pane (detach only: the session keeps running)",
    "×",
  );
  const moveBtn = paneButton(
    "movebtn",
    "pane actions",
    "Pane actions: move this pane to a new tab or another tab's split, or swap it with a neighbour",
    "⋯",
  );
  moveBtn.setAttribute("aria-haspopup", "menu");
  head.append(dotEl, labelEl, moveBtn, splitR, splitD, closeBtn);
  const body = el("div", "pbody");
  const host = el("div", "phost");
  const banner = el("button", "banner");
  banner.type = "button";
  body.append(host, banner);
  root.append(head, body);

  const cs = getComputedStyle(document.documentElement);
  const term = new Terminal({
    fontFamily: cs.getPropertyValue("--font-mono").trim(),
    fontSize: Number.parseFloat(cs.getPropertyValue("--font-term")),
    cursorBlink: true,
    scrollback: 5000,
    // tmux owns the mouse, so a plain drag is tmux's selection (copied on release, see
    // registerOscHandler below). Option-drag on a Mac (Shift-drag elsewhere) bypasses it for a
    // selection that stays highlighted until Cmd+C, as in iTerm.
    macOptionClickForcesSelection: true,
    theme: {
      background: cs.getPropertyValue("--term-bg").trim(),
      foreground: cs.getPropertyValue("--term-fg").trim(),
      selectionBackground: cs.getPropertyValue("--term-selection").trim(),
    },
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // Cmd-click (Ctrl-click off a Mac) opens a URL; a plain click stays the program's (tmux, claude).
  // In the desktop app window.open reaches main.mjs, which hands web URLs to the system browser.
  term.loadAddon(
    new WebLinksAddon.WebLinksAddon((event, uri) => {
      if (event.metaKey || event.ctrlKey) window.open(uri, "_blank", "noopener");
    }),
  );
  // A registered shortcut is never terminal input: xterm must neither consume nor cancel it, so
  // the page dispatcher (keyboard.js) and the Electron main process see it (the old handler
  // swallowed Ctrl+Q and Ctrl+Tab here). Everything else goes to the terminal.
  // Shift+Enter is the new-line key: xterm would send a plain Enter, so it is sent here instead. The
  // handler also runs for keypress and keyup, which must not reach xterm either.
  term.attachCustomKeyEventHandler((event) => {
    if (isNewlineKey(event)) {
      event.preventDefault();
      if (event.type === "keydown") term.input(NEWLINE_INPUT);
      return false;
    }
    return matchShortcut(event, navigator.platform) === null;
  });
  // tmux sends a mouse copy (drag, double or triple click) out as OSC 52: put it on the clipboard.
  // Reads and clears are refused (lib/osc52.js). Returning true marks every OSC 52 handled.
  term.parser.registerOscHandler(52, (data) => {
    const text = clipboardWrite(data);
    if (text === null) return true;
    const clipboard = navigator.clipboard;
    if (!clipboard) reportError("Copy failed: the clipboard needs https or localhost");
    else void clipboard.writeText(text).catch((err) => reportError(`Copy failed: ${err.message}`));
    return true;
  });

  const pane = {
    key,
    kind,
    sid: id,
    ended: ended ?? null, // set: its session ended with the tmux server; the banner resumes it (resume.js)
    label: labelText,
    dir: dir ?? dirOf(kind, id),
    tab: null,
    node: null,
    el: root,
    dot: dotEl,
    labelEl,
    body,
    host,
    banner,
    term,
    fit,
    ro: null,
    ws: null,
    input: createInputBuffer(),
    mounted: false,
    closed: false,
  };
  if (expectedSessionId)
    Object.defineProperty(pane, "expectedSessionId", { value: expectedSessionId, enumerable: true });
  pane.node = { type: "leaf", pane, el: root, parent: null };
  state.panes.set(key, pane);
  // Ctrl/Cmd-click on a printed path to a previewable file opens it beside this pane. The click is
  // mapped to its cell here, not through xterm's link provider: a provider runs on every rendered row
  // and measurably shifted terminal timing under load. Known gaps: a path split by a wrapped line, or
  // printed after wide characters, is not linked; there is no hover underline.
  host.addEventListener("click", (event) => {
    if (!(event.metaKey || event.ctrlKey)) return;
    const link = previewLinkAt(term, pane, event);
    if (link) window.dispatchEvent(new CustomEvent(PREVIEW_OPEN_EVENT, { detail: { path: link.path, source: pane } }));
  });
  labelEl.title = pane.dir ? shortCwd(pane.dir) : labelText;

  term.onData((data) => {
    if (sendInput(pane, data)) return;
    if (pane.ws?.readyState === WebSocket.CONNECTING && !pane.input.push(data))
      showBanner(pane, "Still connecting: some input was not sent. Tap here to reattach.");
  });
  term.onResize(
    ({ rows, cols }) =>
      pane.ws?.readyState === WebSocket.OPEN && pane.ws.send(JSON.stringify({ type: "resize", rows, cols })),
  );
  // One observer per pane: divider drags, window resizes and tab switches all land here.
  pane.ro = new ResizeObserver(() => {
    if (pane.closed || !body.clientWidth || !body.clientHeight) return;
    if (pane.mounted) pane.fit.fit();
    else mountPane(pane);
  });
  pane.ro.observe(body);

  root.addEventListener("pointerdown", () => focusPane(pane), true);
  banner.addEventListener("click", () => {
    if (pane.ended) return void window.dispatchEvent(new CustomEvent(RESUME_REQUEST_EVENT, { detail: { pane } }));
    if (pane.missing || pane.serverRelaunching) return;
    if (pane.server && pane.serverExited) {
      void relaunchServer(pane).then((restarted) => {
        if (restarted && !pane.closed) connect(pane);
      });
    } else connect(pane);
    pane.connectionFailureShown = false;
  });
  closeBtn.addEventListener("click", () => removePane(pane));
  wireSplitButton(splitR, pane, "row");
  wireSplitButton(splitD, pane, "col");
  return pane;
}

export function markFocus(tab) {
  for (const p of leavesOf(tab.root)) p.el.classList.toggle("focused", p === tab.focus);
}

export function focusPane(pane, focusTerm = true) {
  if (pane.server) {
    state.serverFocus = pane;
    saveServers();
    if (focusTerm && pane.mounted) pane.term.focus();
    else if (focusTerm) pane.focusWhenMounted = true;
    return;
  }
  const tab = pane.tab;
  if (!tab || pane.closed) return;
  const changed = tab.focus !== pane;
  tab.focus = pane;
  if (changed) markFocus(tab);
  if (focusTerm && tab === state.activeTab) focusBody(pane);
  if (changed) {
    refreshTab(tab);
    invalidateRail(); // active row highlight changed
    saveLayout();
  }
}

// Idempotent: removePane disposes a pane and closeTab then disposes every leaf again.
export function disposePane(pane) {
  if (pane.closed) return;
  pane.closed = true;
  if (pane.dispose) pane.dispose();
  else {
    pane.ro?.disconnect();
    pane.ws?.close();
    pane.term.dispose();
  }
  state.panes.delete(pane.key);
  window.dispatchEvent(new CustomEvent(PANE_DISPOSED_EVENT, { detail: { pane } }));
}

// Detach one pane: close its socket, dispose its terminal, let the sibling
// take the space. Never kills the tmux session behind it.
export function removePane(pane) {
  if (pane.server) {
    const next = serverPanes().find((p) => p !== pane);
    disposePane(pane);
    pane.el.remove();
    pane.serverTab.el.remove();
    state.serverFocus = next ?? null;
    saveServers();
    renderServers();
    (next?.serverTab.main ?? serverStart).focus();
    return;
  }
  const tab = pane.tab;
  disposePane(pane);
  if (!tab) return;
  if (!detachLeaf(pane)) return closeTab(tab);
  markFocus(tab);
  refreshTab(tab);
  if (tab === state.activeTab) focusBody(tab.focus);
  invalidateRail();
  saveLayout();
}
