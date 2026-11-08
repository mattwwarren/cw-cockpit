// The workspace tree: browse directories, see terminals per directory, launch from a row.

import { q } from "../core/api.js";
import { closestFrom, el, menuEl, TREE_COLLAPSED_CLASS, treeList } from "../core/dom.js";
import { state } from "../core/state.js";
import { KEYS, store } from "../core/store.js";
import { relDir } from "../core/workspace.js";
import { MODES } from "../lib/config-doc.js";
import { isServerTerminal } from "../lib/kinds.js";
import { openConfigEditor } from "./config-editor/index.js";
import { launchDefault, refreshLaunchers } from "./launch.js";
import { closeMenu, showMenu } from "./menu.js";

const nodes = new Map(); // path -> { open, entries, loaded, loading, error }
let clickTimer = null;
let pressTimer = null;

export function applyCollapsed(collapsed) {
  document.body.classList.toggle(TREE_COLLAPSED_CLASS, collapsed);
  store.set(KEYS.treeCollapsed, collapsed ? "1" : "0");
}

async function loadNode(path) {
  const n = nodes.get(path) ?? { open: false, entries: [], loaded: false };
  nodes.set(path, n);
  if (n.loading) return;
  n.loading = true;
  try {
    const r = await fetch(`/api/tree?path=${encodeURIComponent(path)}&${q}`);
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    n.entries = body.entries;
    n.loaded = true;
    n.error = null;
  } catch (e) {
    n.error = e.message;
  } finally {
    n.loading = false;
    renderTree();
  }
}

function toggleNode(path) {
  const n = nodes.get(path) ?? { open: false, entries: [], loaded: false };
  nodes.set(path, n);
  n.open = !n.open;
  if (n.open && !n.loaded) loadNode(path);
  else renderTree();
}

// Use the complete terminal feed: descendants need not have been loaded in the tree.
export function directoryTerminals(path) {
  return state.terminals.filter((term) => {
    if (isServerTerminal(term)) return false;
    const relative = relDir(term.dir);
    return relative !== null && (!path || relative === path || relative.startsWith(`${path}/`));
  });
}

export function updateTreeTerminalCounts() {
  for (const row of treeList.querySelectorAll(".noderow")) {
    const path = row.getAttribute("data-path");
    const sessions = directoryTerminals(path);
    const count = row.querySelector(".terminal-count");
    if (!(count instanceof HTMLElement)) continue;
    const exited = sessions.filter((t) => t.exited).length;
    const description = `${sessions.length} ${sessions.length === 1 ? "terminal" : "terminals"} in this directory and subdirectories${exited ? `, ${exited} exited with retained output` : ""}`;
    count.hidden = !sessions.length && path !== "";
    count.textContent = state.terminalsOk ? String(sessions.length) : state.terminalsSettled ? "?" : "…";
    count.title = state.terminalsOk
      ? description
      : `Terminal counts ${state.terminalsSettled ? "unavailable" : "loading"}${sessions.length ? `; last known: ${description}` : ""}`;
    // Part of the row's accessible name; the visible count is aria-hidden ("2" alone means nothing).
    const note = row.querySelector(".terminal-note");
    if (note) note.textContent = count.title;
  }
}

function nodeRow({ name, path, depth, git, children }, isRoot = false) {
  const n = nodes.get(path);
  const wrap = el("li", `noderow${state.menuPath === path && !menuEl.hidden ? " menuopen" : ""}`);
  // A list of buttons, not an ARIA tree: a tree may not contain the "more" button, and it promises
  // arrow-key navigation this panel does not have. Nesting depth is carried by aria-level.
  wrap.setAttribute("aria-level", String(depth + 1));
  wrap.dataset.path = path;
  if (!children) wrap.dataset.leaf = "1";
  const main = el("button", `node${isRoot ? " isroot" : ""}`);
  main.type = "button";
  main.style.setProperty("--depth", String(depth)); // the indent is computed in styles/tree.css
  if (children) main.setAttribute("aria-expanded", String(!!n?.open));
  main.title = "click to expand, double-click to launch the default, ⋯ for more";
  const caret = el("span", "caret", children ? (n?.open ? "▾" : "▸") : "·");
  caret.setAttribute("aria-hidden", "true");
  main.append(caret, el("span", "nname", name));
  if (git) main.append(el("span", "tag", "git"));
  const count = el("span", "tag terminal-count");
  count.setAttribute("aria-hidden", "true");
  main.append(count, el("span", "terminal-note sr-only"));
  const more = el("button", "iconbtn more", "⋯");
  more.type = "button";
  more.setAttribute("aria-label", `Sessions and launchers in ${name}`);
  more.title = "Sessions and launchers…";
  wrap.append(main, more);
  return wrap;
}

export function renderTree() {
  const scroll = treeList.scrollTop;
  treeList.replaceChildren();
  treeList.append(nodeRow({ name: state.launchRoot, path: "", depth: 0, git: false, children: true }, true));
  const walk = (path, depth) => {
    const n = nodes.get(path);
    if (!n?.open) return;
    if (n.error) treeList.append(el("li", "nodeerr", n.error));
    else if (n.loading && !n.loaded) treeList.append(el("li", "nodeerr", "loading…"));
    for (const e of n.entries) {
      treeList.append(nodeRow({ ...e, depth }));
      walk(e.path, depth + 1);
    }
  };
  walk("", 1);
  updateTreeTerminalCounts();
  treeList.scrollTop = scroll;
}

// -- tree gestures: click = browse, double-click = default launcher,
//    right-click / long-press / ⋯ = choose a launcher --
const pathOf = (target) => target.closest(".noderow")?.dataset.path;

function wireTreeGestures() {
  treeList.addEventListener("click", (e) => {
    const path = pathOf(e.target);
    if (path === undefined) return;
    const more = closestFrom(e, ".more");
    if (more) {
      const rect = more.getBoundingClientRect();
      showMenu(path, rect.left, rect.bottom);
      return;
    }
    const row = closestFrom(e, ".noderow");
    if (!row || !closestFrom(e, ".node")) return;
    // Delay the toggle so a double-click does not also expand/collapse twice.
    clearTimeout(clickTimer);
    if (row.dataset.leaf === "1") return; // nothing to expand
    clickTimer = setTimeout(() => toggleNode(path), 220);
  });
  treeList.addEventListener("dblclick", (e) => {
    const path = pathOf(e.target);
    if (path === undefined || !closestFrom(e, ".node")) return;
    clearTimeout(clickTimer);
    launchDefault(path);
  });
  treeList.addEventListener("contextmenu", (e) => {
    const path = pathOf(e.target);
    if (path === undefined) return;
    e.preventDefault();
    clearTimeout(clickTimer);
    showMenu(path, e.clientX, e.clientY);
  });
  treeList.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    const path = pathOf(e.target);
    if (path === undefined) return;
    const { clientX: x, clientY: y } = e;
    pressTimer = setTimeout(() => {
      clearTimeout(clickTimer);
      showMenu(path, x, y);
    }, 500);
  });
  for (const ev of ["pointerup", "pointercancel", "pointermove"])
    treeList.addEventListener(ev, () => clearTimeout(pressTimer));
}

export function initTree() {
  const stored = store.get(KEYS.treeCollapsed);
  document.body.classList.toggle(
    TREE_COLLAPSED_CLASS,
    stored === null ? matchMedia("(max-width: 700px)").matches : stored === "1",
  );
  document.getElementById("treecollapse").addEventListener("click", () => applyCollapsed(true));
  document.getElementById("treeopen").addEventListener("click", () => applyCollapsed(false));
  document
    .getElementById("treeconfig")
    .addEventListener("click", () =>
      openConfigEditor({ mode: "launchers", returnFocus: document.getElementById("treeconfig") }),
    );
  // A saved config may have changed `root`: the cached tree, the root row's name and any open
  // launcher menu all describe the old root. refreshLaunchers() recomputes launchRoot.
  addEventListener(MODES.launchers.savedEvent, async () => {
    await refreshLaunchers();
    closeMenu();
    nodes.clear();
    nodes.set("", { open: true, entries: [], loaded: false });
    renderTree();
    loadNode("");
  });
  wireTreeGestures();
  nodes.set("", { open: true, entries: [], loaded: false });
  refreshLaunchers().then(() => {
    renderTree();
    loadNode("");
  });
}
