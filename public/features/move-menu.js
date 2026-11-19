// The pane "⋯" menu and the tab context menu: the keyboard and pointer route to every move
// (dragging is never the only way). Delegated from the document, so panes and tabs made later work.
// This module is outside the import cycle: only app.js imports it.
import { closestFrom } from "../core/dom.js";
import { state } from "../core/state.js";
import { leavesOf } from "../lib/layout.js";
import { paneMenuModel, tabMenuModel } from "../lib/move-menu.js";
import { shortCwd } from "../lib/sessions.js";
import { shiftIndex } from "../lib/tab-order.js";
import { showActionMenu } from "./menu.js";
import { movePaneToNewTab, movePaneToTab, paneOf, swapWith, tabOf } from "./pane-move.js";
import { saveLayout } from "./persistence.js";
import { groupTabsOf, moveTabInGroup, workspaceOf } from "./tab-groups.js";
import { inTabNameField, startRename } from "./tab-rename.js";

function openPaneMenu(button) {
  const pane = paneOf(button.closest(".pane"));
  if (!pane?.tab) return;
  // Entries close over the tab and pane objects as they are now, so a tab that opens or closes
  // while the menu is up cannot redirect a pick.
  const tabs = new Map(state.tabList.filter((t) => t !== pane.tab).map((t) => [t.main.id, t]));
  const siblings = new Map(
    leavesOf(pane.tab.root)
      .filter((p) => p !== pane)
      .map((p) => [p.key, p]),
  );
  const model = paneMenuModel({
    alone: siblings.size === 0,
    siblings: [...siblings].map(([id, p]) => ({ id, label: p.label })),
    tabs: [...tabs].map(([id, t]) => ({
      id,
      label: t.label.textContent ?? "",
      hint: shortCwd(workspaceOf(t)),
    })),
  });
  const run = (entry) => {
    if (entry.action === "new-tab") movePaneToNewTab(pane);
    else if (entry.action === "to-tab") movePaneToTab(pane, tabs.get(entry.id));
    else if (entry.action === "swap") swapWith(pane, siblings.get(entry.id));
  };
  const rect = button.getBoundingClientRect();
  showActionMenu({
    title: `Pane actions · ${pane.label}`,
    x: rect.left,
    y: rect.bottom,
    returnFocus: () => button,
    items: model.map((entry) => ({ ...entry, onPick: () => run(entry) })),
  });
}

function openTabMenu(tab, event) {
  const group = groupTabsOf(tab);
  const index = group.indexOf(tab);
  const rect = tab.main.getBoundingClientRect();
  // A key that raises contextmenu (Menu, Shift+F10) carries no pointer position: open at the tab.
  const keyboard = event.clientX === 0 && event.clientY === 0;
  const model = tabMenuModel({ index, count: group.length });
  showActionMenu({
    title: `Tab actions · ${tab.label.textContent ?? ""}`,
    x: keyboard ? rect.left : event.clientX,
    y: keyboard ? rect.bottom : event.clientY,
    returnFocus: () => tab.main,
    items: model.map((entry) => ({
      ...entry,
      onPick: () => {
        if (entry.action === "rename") return startRename(tab);
        if (moveTabInGroup(tab, shiftIndex(group.length, index, entry.action === "left" ? -1 : 1))) saveLayout();
        tab.main.focus();
      },
    })),
  });
}

export function initMoveMenu() {
  document.addEventListener("click", (e) => {
    const button = closestFrom(e, ".movebtn");
    if (button) openPaneMenu(button);
  });
  // The tab's own menu: right-click, and the Menu key or Shift+F10 on a focused tab button, which the
  // browser raises as the same event (no key handler of ours, so no terminal key is touched).
  document.addEventListener("contextmenu", (e) => {
    if (inTabNameField(e)) return; // the name field keeps its own cut / copy / paste menu
    const box = closestFrom(e, "#tabs .tab");
    const tab = tabOf(box);
    if (!tab) return;
    e.preventDefault();
    openTabMenu(tab, e);
  });
}
