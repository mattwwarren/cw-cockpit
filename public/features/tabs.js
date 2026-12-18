// Tabs: one bordered box per layout tree, and every way of opening a session into one.
import { addTabBtn, el, emptyEl, panesEl, serverDrawer, tabBox, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { WORK_TAB_ACTIVATED_EVENT, WORK_TAB_DEACTIVATED_EVENT } from "../lib/events.js";
import { isServerTerminal, KIND_BOARD, KIND_CLAUDE, KIND_TMUX } from "../lib/kinds.js";
import { leavesOf, paneKey } from "../lib/layout.js";
import { dotClass } from "../lib/sessions.js";
import { gotoIndex, nextIndex } from "../lib/tab-order.js";
import { createPane, disposePane, focusPane, markFocus, showBanner } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { invalidateRail } from "./rail.js";
import { addServer, renderServers, saveServers } from "./servers.js";
import { displayOrderTabs, expandGroup, refreshTabGroups, scrollTabIntoView, workspaceOf } from "./tab-groups.js";

// Status dot for a pane, from the same lists the rail uses.
function paneDot(pane) {
  if (pane.kind === KIND_BOARD) return "";
  if (pane.kind === KIND_CLAUDE) {
    const a = state.agents.find((x) => x.id === pane.sid);
    return a && state.agentsOk ? dotClass(a) : "";
  }
  const live = state.terminals.find((x) => x.name === pane.sid);
  return live?.exited ? "done" : "";
}

export function updateTabs() {
  for (const p of state.panes.values()) {
    p.dot.className = `dot ${paneDot(p)}`;
    if (p.serverTab) p.serverTab.dot.className = p.dot.className;
    if (p.serverTab && state.terminalsOk) {
      const live = state.terminals.find((x) => x.name === p.sid);
      const wasExited = Boolean(p.serverExited);
      p.missing = !live;
      p.banner.disabled = !live || Boolean(p.serverRelaunching);
      if (!live) {
        p.serverExited = false;
        showBanner(p, "Session ended and is no longer available. Start a new server to run the command again.");
      } else if (live.exited) {
        p.serverExited = true;
        const code = live.exitCode === null ? "" : ` (exit ${live.exitCode})`;
        showBanner(p, `Server exited${code}. Relaunch server.`);
        if (!wasExited && p.el.contains(document.activeElement)) p.banner.focus();
      } else {
        p.serverExited = false;
        if (wasExited) p.banner.classList.remove("show");
      }
      const status = !live
        ? "Session ended"
        : live.exited
          ? `Exited${live.exitCode === null ? "" : ` (${live.exitCode})`}`
          : "Running";
      p.serverTab.label.textContent = `${p.label} · ${status}`;
      p.serverTab.main.title = `${p.label} · ${status}`;
    }
  }
  for (const t of state.tabList) refreshTab(t);
  refreshTabGroups();
}

export function refreshTab(tab) {
  const ls = leavesOf(tab.root);
  const lead = tab.focus ?? ls[0];
  const automatic = ls.length > 1 ? `${lead.label} +${ls.length - 1}` : lead.label;
  const name = tab.name ?? automatic; // the operator's name wins (tab-rename.js)
  tab.label.textContent = name;
  tab.dot.className = lead.dot.className;
  tab.x.setAttribute("aria-label", `close tab ${name}`);
  const dirs = [...new Set(ls.map((p) => p.dir || "Unknown location"))];
  tab.main.title = (tab.name ? [automatic, ...dirs] : dirs).join("\n");
}

/**
 * Makes `tab` the active one. `restore` is the startup restore: the saved fold state stands.
 * Otherwise the tab's group unfolds so the selection is visible; no other group ever folds
 * (folding is the operator's, with a group's button).
 * @param {{ restore?: boolean }} [how]
 */
export function activateTab(tab, how = {}) {
  const { restore = false } = how;
  const previous = state.activeTab;
  state.activeTab = tab;
  if (previous && previous !== tab)
    window.dispatchEvent(new CustomEvent(WORK_TAB_DEACTIVATED_EVENT, { detail: { tab: previous } }));
  if (tab && !restore) expandGroup(workspaceOf(tab));
  for (const t of state.tabList) {
    const on = t === tab;
    t.el.classList.toggle("active", on);
    t.main.setAttribute("aria-selected", String(on));
    t.view.classList.toggle("active", on);
  }
  emptyEl.hidden = state.tabList.length > 0;
  refreshTabGroups();
  if (tab) {
    window.dispatchEvent(new CustomEvent(WORK_TAB_ACTIVATED_EVENT, { detail: { tab } }));
    scrollTabIntoView(tab);
    focusPane(tab.focus);
  }
  invalidateRail();
  saveLayout();
}

// Next / previous tab in strip order, wrapping.
/** @param {number} delta  1 for next, -1 for previous */
export function cycleTab(delta) {
  const tabs = displayOrderTabs();
  const index = nextIndex(tabs.length, tabs.indexOf(state.activeTab), delta);
  if (index >= 0) activateTab(tabs[index]);
}

// Ctrl+1..8 jump to that tab, Ctrl+9 to the last, in strip order.
/** @param {number} n */
export function gotoTab(n) {
  const tabs = displayOrderTabs();
  const index = gotoIndex(tabs.length, n);
  if (index !== null) activateTab(tabs[index]);
}

let tabSerial = 0;

// Tab = one bordered box holding two real buttons: select and close (tab-close.js wires closing).
/** @param {any} root @param {any} focus @param {string | null} [name]  the operator's name for it */
export function createTab(root, focus, name = null) {
  // The id is what the group's tablist owns (ownTabs).
  const { box, main, dot, label, close: x } = tabBox({ id: `tab-${++tabSerial}` });
  const view = el("div", "tabview");
  root.el.style.flex = "1 1 0px";
  view.append(root.el);
  const tab = { el: box, main, dot, label, x, view, root, focus, name };
  for (const p of leavesOf(root)) p.tab = tab;
  main.addEventListener("click", () => activateTab(tab));
  tabsEl.append(box);
  panesEl.append(view);
  state.tabList.push(tab);
  markFocus(tab);
  refreshTab(tab);
  return tab;
}

/**
 * Takes a tab away and disposes its panes, leaving their sessions running (the operator's close, which
 * ends them, is requestCloseTab in tab-close.js), except `keep`: a pane that was already moved to
 * another tab and must stay alive. When `keep`'s tab is not the active one it becomes active, in
 * place of the closed tab's neighbour. Saves exactly once on every path.
 * @param {any} tab
 * @param {any} [keep]
 */
export function closeTab(tab, keep = null) {
  const closesBoard = leavesOf(tab.root).some((pane) => pane.kind === KIND_BOARD);
  for (const p of leavesOf(tab.root)) if (p !== keep) disposePane(p);
  tab.el.remove();
  tab.view.remove();
  const i = state.tabList.indexOf(tab);
  state.tabList.splice(i, 1);
  const moved = keep?.tab && keep.tab !== tab ? keep.tab : null;
  if (moved && state.activeTab !== moved) activateTab(moved);
  else if (state.activeTab === tab) {
    const successor = state.tabList[Math.min(i, state.tabList.length - 1)] ?? null;
    activateTab(successor);
    if (closesBoard && !successor) addTabBtn.focus();
  } else saveLayout();
  refreshTabGroups();
}

// Every way of opening a session (rail, tree launch, + button) lands here.
// A session already on screen gets its pane focused instead of a second attach.
/** @param {{ kind: string, id: string, label?: string, dot?: string, dir?: string, expectedSessionId?: string }} spec */
export function openSession({ kind, id, label, dot, dir, expectedSessionId }) {
  const existing = state.panes.get(paneKey(kind, id));
  if (existing?.server) {
    serverDrawer.open = true;
    state.serverFocus = existing;
    renderServers();
    focusPane(existing);
    return existing;
  }
  if (kind === KIND_TMUX && state.terminals.some((t) => t.name === id && isServerTerminal(t))) {
    serverDrawer.open = true;
    const pane = addServer(id, label ?? id);
    saveServers();
    focusPane(pane);
    return pane;
  }
  if (focusExistingPane(existing)) return existing;
  const pane = createPane({ kind, id, label, dot, dir, expectedSessionId });
  activateTab(createTab(pane.node, pane));
  return pane;
}

export function isWorkPane(pane) {
  return (
    pane &&
    !pane.closed &&
    !pane.server &&
    state.panes.get(pane.key) === pane &&
    state.tabList.includes(pane.tab) &&
    leavesOf(pane.tab.root).includes(pane)
  );
}

/** Focus a pane in a live work tab, including its normal first mount when revealed. */
export function focusExistingPane(pane) {
  if (!isWorkPane(pane)) return false;
  focusPane(pane, false);
  activateTab(pane.tab);
  return true;
}
