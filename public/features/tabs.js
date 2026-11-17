// Tabs: one bordered box per layout tree, and every way of opening a session into one.
import { el, emptyEl, panesEl, serverDrawer, tabBox, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { isServerTerminal, KIND_CLAUDE, KIND_TMUX } from "../lib/kinds.js";
import { leavesOf, paneKey } from "../lib/layout.js";
import { dotClass } from "../lib/sessions.js";
import { gotoIndex, nextIndex } from "../lib/tab-order.js";
import { connect, createPane, disposePane, focusPane, markEnded, markFocus, showBanner } from "./panes.js";
import { saveLayout } from "./persistence.js";
import { invalidateRail } from "./rail.js";
import { addServer, renderServers, saveServers } from "./servers.js";
import { noteTabSwitch } from "./tab-focus.js";
import { displayOrderTabs, expandGroup, refreshTabGroups, scrollTabIntoView, workspaceOf } from "./tab-groups.js";

// Status dot for a pane, from the same lists the rail uses.
function paneDot(pane) {
  if (pane.kind === KIND_CLAUDE) {
    const a = state.agents.find((x) => x.id === pane.sid);
    return a && state.agentsOk ? dotClass(a) : "";
  }
  const live = state.terminals.find((x) => x.name === pane.sid);
  return live?.exited ? "done" : "";
}

/**
 * A work terminal's session can end with its tmux server while its pane is open (a shutdown that
 * stopped tmux first): once the terminal poll lists it as ended, the pane offers to resume it. One
 * resumed elsewhere (another window) is live again, so the pane reattaches.
 */
function syncEnded(p) {
  if (p.kind !== KIND_TMUX || p.server || !state.terminalsOk || p.resuming) return;
  const live = state.terminals.some((t) => t.name === p.sid);
  const ended = live ? null : state.ended.find((e) => e.name === p.sid);
  if (ended && p.ended?.claude !== ended.claude) markEnded(p, ended);
  else if (live && p.ended) {
    p.ended = null;
    if (p.mounted && !p.closed) connect(p);
  }
}

export function updateTabs() {
  for (const p of state.panes.values()) {
    syncEnded(p);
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
  tab.label.textContent = ls.length > 1 ? `${lead.label} +${ls.length - 1}` : lead.label;
  tab.dot.className = lead.dot.className;
  tab.x.setAttribute("aria-label", `detach tab ${lead.label}`);
  tab.main.title = [...new Set(ls.map((p) => p.dir || "Unknown location"))].join("\n");
}

/**
 * Makes `tab` the active one. `restore` is the startup restore: the saved fold state stands and
 * focus mode treats the tab's workspace as already settled. `cycling` marks a Ctrl+Tab-style
 * switch, which never folds other groups (see tab-focus.js).
 * @param {{ restore?: boolean, cycling?: boolean }} [how]
 */
export function activateTab(tab, how = {}) {
  const { restore = false, cycling = false } = how;
  state.activeTab = tab;
  // Focus mode first: it must see which groups are folded before this switch reveals the target's.
  if (tab) noteTabSwitch(tab, { restore, cycling });
  // The target's group must be open or the selection is invisible (focus mode folds the rest later).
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
    scrollTabIntoView(tab);
    focusPane(tab.focus);
  }
  invalidateRail();
  saveLayout();
}

// Next / previous tab in strip order, wrapping.
/**
 * @param {number} delta  1 for next, -1 for previous
 * @param {{ cycling?: boolean }} [how]  cycling: Ctrl is held, so focus mode waits for its release
 */
export function cycleTab(delta, how = {}) {
  const { cycling = false } = how;
  const tabs = displayOrderTabs();
  const index = nextIndex(tabs.length, tabs.indexOf(state.activeTab), delta);
  if (index >= 0) activateTab(tabs[index], { cycling });
}

// Ctrl+1..8 jump to that tab, Ctrl+9 to the last, in strip order.
/** @param {number} n */
export function gotoTab(n) {
  const tabs = displayOrderTabs();
  const index = gotoIndex(tabs.length, n);
  if (index !== null) activateTab(tabs[index]);
}

let tabSerial = 0;

// Tab = one bordered box holding two real buttons: select and close.
export function createTab(root, focus) {
  // The id is what the group's tablist owns (ownTabs).
  const { box, main, dot, label, close: x } = tabBox({ id: `tab-${++tabSerial}` });
  const view = el("div", "tabview");
  root.el.style.flex = "1 1 0px";
  view.append(root.el);
  const tab = { el: box, main, dot, label, x, view, root, focus };
  for (const p of leavesOf(root)) p.tab = tab;
  main.addEventListener("click", () => activateTab(tab));
  x.addEventListener("click", () => closeTab(tab));
  // Middle-click closes (detaches) like the close button. mousedown is cancelled so Linux does not
  // start autoscroll or paste the primary selection.
  box.addEventListener("mousedown", (event) => {
    if (event.button === 1) event.preventDefault();
  });
  box.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    event.preventDefault();
    closeTab(tab);
  });
  tabsEl.append(box);
  panesEl.append(view);
  state.tabList.push(tab);
  markFocus(tab);
  refreshTab(tab);
  return tab;
}

/**
 * Closes (detaches) a tab and disposes its panes, except `keep`: a pane that was already moved to
 * another tab and must stay alive. When `keep`'s tab is not the active one it becomes active, in
 * place of the closed tab's neighbour. Saves exactly once on every path.
 * @param {any} tab
 * @param {any} [keep]
 */
export function closeTab(tab, keep = null) {
  for (const p of leavesOf(tab.root)) if (p !== keep) disposePane(p);
  tab.el.remove();
  tab.view.remove();
  const i = state.tabList.indexOf(tab);
  state.tabList.splice(i, 1);
  const moved = keep?.tab && keep.tab !== tab ? keep.tab : null;
  if (moved && state.activeTab !== moved) activateTab(moved);
  else if (state.activeTab === tab) activateTab(state.tabList[Math.min(i, state.tabList.length - 1)] ?? null);
  else saveLayout();
  refreshTabGroups();
}

// Every way of opening a session (rail, tree launch, + button) lands here.
// A session already on screen gets its pane focused instead of a second attach.
/** @param {{ kind: string, id: string, label?: string, dot?: string, dir?: string }} spec */
export function openSession({ kind, id, label, dot, dir }) {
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
  if (existing?.tab) {
    activateTab(existing.tab);
    focusPane(existing);
    return existing;
  }
  const pane = createPane({ kind, id, label, dot, dir });
  activateTab(createTab(pane.node, pane));
  return pane;
}
