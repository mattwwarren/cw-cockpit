// Tabs grouped by workspace directory: one collapsible group per directory.
import { addTabBtn, el, tabsEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { store } from "../core/store.js";
import { relDir } from "../core/workspace.js";
import { leavesOf } from "../lib/layout.js";
import { shortCwd } from "../lib/sessions.js";

export const tabGroups = new Map();
export const collapsedGroups = new Set();
try {
  const saved = JSON.parse(store.get("cockpit.tabgroups.collapsed") ?? "[]");
  if (Array.isArray(saved)) for (const p of saved) if (typeof p === "string") collapsedGroups.add(p);
} catch {
  // Invalid saved disclosure state leaves groups expanded.
}
let nextGroupId = 0;

export const saveCollapsedGroups = () => store.set("cockpit.tabgroups.collapsed", JSON.stringify([...collapsedGroups]));

export const workspaceOf = (tab) => leavesOf(tab.root)[0]?.dir || "Unknown location";
// Every tab in the order the strip shows them (group by group), including tabs in folded groups:
// this is the order Ctrl+Tab and Ctrl+1..9 walk.
export const displayOrderTabs = () =>
  [...tabGroups.values()].flatMap((group) =>
    [...group.members.children].map((node) => state.tabList.find((t) => t.el === node)).filter((t) => t !== undefined),
  );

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
      const current = el("span", "group-current", "active");
      const members = el("div", "tabgroup-members");
      members.setAttribute("role", "tablist");
      members.setAttribute("aria-label", path);
      members.id = `workspace-tabs-${++nextGroupId}`;
      button.setAttribute("aria-controls", members.id);
      button.append(caret, label, count, current);
      box.append(button, members);
      group = { el: box, button, caret, label, count, current, members };
      tabGroups.set(path, group);
      tabsEl.append(box);
      button.addEventListener("click", () => {
        if (collapsedGroups.has(path)) collapsedGroups.delete(path);
        else collapsedGroups.add(path);
        refreshTabGroups();
        saveCollapsedGroups();
      });
    }
    const collapsed = collapsedGroups.has(path);
    const active = tabs.includes(state.activeTab);
    group.button.setAttribute("aria-expanded", String(!collapsed));
    group.button.setAttribute(
      "aria-label",
      `${path}, ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}${active ? ", active terminal" : ""}`,
    );
    group.button.title = path;
    group.label.textContent = workspaceLabel(path);
    group.count.textContent = String(tabs.length);
    group.caret.textContent = collapsed ? "▸" : "▾";
    group.current.hidden = !collapsed || !active;
    group.el.classList.toggle("contains-active", active);
    group.el.classList.toggle("collapsed", collapsed);
    for (const tab of tabs) {
      if (tab.el.parentElement !== group.members) group.members.append(tab.el);
      tab.el.hidden = collapsed;
    }
  }
}
