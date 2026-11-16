// Tabs grouped by workspace directory: one collapsible group per directory.
import { addTabBtn, el, ownTabs, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { KEYS, store } from "../core/store.js";
import { relDir } from "../core/workspace.js";
import { KIND_PREVIEW } from "../lib/kinds.js";
import { leavesOf } from "../lib/layout.js";
import { shortCwd } from "../lib/sessions.js";
import { pluralNoun } from "../lib/values.js";

// Group state is private to this module; everything else goes through the functions below.
const tabGroups = new Map();
const collapsedGroups = new Set();
/** @type {((path: string, open: boolean) => void)[]} */
const manualToggleListeners = [];
try {
  const saved = JSON.parse(store.get(KEYS.tabGroupsCollapsed) ?? "[]");
  if (Array.isArray(saved)) for (const p of saved) if (typeof p === "string") collapsedGroups.add(p);
} catch {
  // Invalid saved disclosure state leaves groups expanded.
}
let nextGroupId = 0;

const saveCollapsedGroups = () => store.set(KEYS.tabGroupsCollapsed, JSON.stringify([...collapsedGroups]));

/** @param {string} path  a workspace directory */
const isGroupCollapsed = (path) => collapsedGroups.has(path);
/** Workspaces that have a tab and whose group is unfolded (a group not drawn yet counts as unfolded). */
export const openGroups = () =>
  [...new Set(state.tabList.map(workspaceOf))].filter((path) => !collapsedGroups.has(path));

/**
 * Unfolds / folds a group and persists it. Returns whether anything changed; the caller refreshes.
 * @param {string} path
 */
export function expandGroup(path) {
  const changed = collapsedGroups.delete(path);
  if (changed) saveCollapsedGroups();
  return changed;
}
/** @param {string} path */
export function collapseGroup(path) {
  if (collapsedGroups.has(path)) return false;
  collapsedGroups.add(path);
  saveCollapsedGroups();
  return true;
}
/** Called when the operator toggles a group with its button. @param {(path: string, open: boolean) => void} listener */
export const onManualGroupToggle = (listener) => void manualToggleListeners.push(listener);

/** Scrolls a tab (or its folded group's button, when the tab is hidden) into view in the strip. */
export function scrollTabIntoView(tab) {
  (tab.el.hidden ? tabGroups.get(workspaceOf(tab))?.button : tab.el)?.scrollIntoView({
    block: "nearest",
    inline: "nearest",
  });
}

// A preview pane never decides the tab's group unless it is alone in the tab: its directory is the
// file's, not the work's. Otherwise the first non-preview leaf (or the first leaf) decides.
export const workspaceOf = (tab) => {
  const leaves = leavesOf(tab.root);
  const lead = leaves.find((p) => p.kind !== KIND_PREVIEW) ?? leaves[0];
  return lead?.dir || "Unknown location";
};
// Every tab in the order the strip shows them (group by group), including tabs in folded groups:
// this is the order Ctrl+Tab and Ctrl+1..9 walk.
export const displayOrderTabs = () => [...tabGroups.values()].flatMap(tabsOf);

/** The tabs a group holds, in the order the strip shows them. @param {{ members: Element }} group */
const tabsOf = (group) =>
  [...group.members.children].map((node) => state.tabList.find((t) => t.el === node)).filter((t) => t !== undefined);

/** The tabs in `tab`'s group, in the order the strip shows them (empty when it has no group yet). */
export function groupTabsOf(tab) {
  const group = tabGroups.get(workspaceOf(tab));
  return group ? tabsOf(group) : [];
}

/**
 * Moves a tab inside its own group. `index` is the tab's final position among its group's tabs in
 * strip order, clamped to the group. False, and nothing changed, when the tab has no group or the
 * position is unchanged. The group's own slots in `state.tabList` are rewritten in place, so group
 * order (first appearance in the list) is the same after a reload. Saving is the caller's:
 * this module must not import persistence.js.
 */
export function moveTabInGroup(tab, index) {
  const group = tabGroups.get(workspaceOf(tab));
  const all = group ? tabsOf(group) : [];
  const from = all.indexOf(tab);
  if (!group || from < 0) return false;
  const to = Math.max(0, Math.min(all.length - 1, index));
  if (to === from) return false;
  const order = all.filter((t) => t !== tab);
  order.splice(to, 0, tab);
  const slots = all.map((t) => state.tabList.indexOf(t)).sort((x, y) => x - y);
  slots.forEach((slot, i) => {
    state.tabList[slot] = order[i];
  });
  const next = order[to + 1];
  if (next) next.el.before(tab.el);
  else group.members.append(tab.el);
  refreshTabGroups();
  return true;
}

function workspaceLabel(path) {
  const relative = relDir(path);
  const label = relative === null ? shortCwd(path) : relative || state.launchRoot;
  const chars = Array.from(label);
  return chars.length > 32 ? `${chars.slice(0, 9).join("")}…${chars.slice(-22).join("")}` : label;
}

export function refreshTabGroups() {
  const grouped = new Map();
  for (const tab of state.tabList) {
    const path = workspaceOf(tab);
    if (!grouped.has(path)) grouped.set(path, []);
    grouped.get(path).push(tab);
  }
  for (const [path, group] of tabGroups) {
    if (grouped.has(path)) continue;
    // Preserve tab nodes if removing their former group (e.g. after closing a split).
    for (const tab of state.tabList) if (group.members.contains(tab.el)) tabsEl.append(tab.el);
    if (group.el.contains(document.activeElement)) (state.activeTab?.main ?? addTabBtn).focus();
    group.el.remove();
    tabGroups.delete(path);
  }
  for (const [path, tabs] of grouped) {
    let group = tabGroups.get(path);
    if (!group) {
      const box = el("div", "tabgroup");
      box.setAttribute("role", "group");
      box.setAttribute("aria-label", path);
      const button = el("button", "tabgroup-toggle");
      button.type = "button";
      const caret = el("span", "group-caret");
      caret.setAttribute("aria-hidden", "true");
      const label = el("span", "group-label");
      const count = el("span", "group-count");
      const countText = el("span");
      const countUnit = el("span", "sr-only");
      count.append(countText, countUnit);
      const current = el("span", "group-current", "active");
      const currentNote = el("span", "sr-only");
      const members = el("div", "tabgroup-members");
      members.id = `workspace-tabs-${++nextGroupId}`;
      // The tablist is an empty sibling that owns the tab buttons (see ownTabs in core/dom.js).
      const list = el("div", "sr-only");
      list.setAttribute("role", "tablist");
      list.setAttribute("aria-label", path);
      button.setAttribute("aria-controls", members.id);
      button.append(caret, label, count, current, currentNote);
      box.append(button, members, list);
      group = { el: box, button, caret, label, count: countText, countUnit, current, currentNote, members, list };
      tabGroups.set(path, group);
      tabsEl.append(box);
      button.addEventListener("click", () => {
        const open = isGroupCollapsed(path);
        if (open) expandGroup(path);
        else collapseGroup(path);
        refreshTabGroups();
        for (const listener of manualToggleListeners) listener(path, open);
      });
    }
    const collapsed = collapsedGroups.has(path);
    const active = tabs.includes(state.activeTab);
    group.button.setAttribute("aria-expanded", String(!collapsed));
    // The button is named by its own text (short label, count, state), so the visible and spoken
    // names agree; the full path is the tooltip and so its description.
    group.button.title = path;
    group.label.textContent = workspaceLabel(path);
    group.count.textContent = String(tabs.length);
    group.countUnit.textContent = ` ${pluralNoun(tabs.length, "tab")}`;
    group.currentNote.textContent = active && !collapsed ? "has the active terminal" : "";
    group.caret.textContent = collapsed ? "▸" : "▾";
    group.current.hidden = !collapsed || !active;
    group.el.classList.toggle("contains-active", active);
    group.el.classList.toggle("collapsed", collapsed);
    for (const tab of tabs) {
      if (tab.el.parentElement !== group.members) group.members.append(tab.el);
      tab.el.hidden = collapsed;
    }
  }
  // Second pass, once every tab sits in its final group: a tab that changed groups is still in its
  // old group's DOM until the loop above reaches its new one, so owning inside that loop could give
  // one tab to two tablists. Each group owns the tabs it holds, in the order the strip shows them.
  for (const group of tabGroups.values()) {
    ownTabs(
      group.list,
      tabsOf(group).map((tab) => tab.main),
      !group.el.classList.contains("collapsed"),
    );
  }
}
