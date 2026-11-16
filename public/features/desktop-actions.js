// App-scope shortcut actions (public/lib/shortcuts.js). Two doors lead here: the native menu
// dispatches a DESKTOP_ACTION_EVENT (lib/events.js), and keyboard.js calls runAppAction on a keypress.

import { addTabBtn, isTreeCollapsed, reportError, serverDrawer, serverStart } from "../core/dom.js";
import { state } from "../core/state.js";
import { DESKTOP_ACTION_EVENT } from "../lib/events.js";
import { openConfigEditor } from "./config-editor/index.js";
import { splitPane } from "./launch.js";
import { removePane } from "./panes.js";
import { selectServer, serverPanes } from "./servers.js";
import { closeTab, cycleTab, gotoTab } from "./tabs.js";
import { applyCollapsed } from "./tree.js";

function copySelection() {
  const selected = [...state.panes.values()].find((p) => p.el.contains(document.activeElement));
  const text = selected?.term?.getSelection() ?? selected?.frame?.contentDocument?.getSelection()?.toString();
  if (text) void navigator.clipboard.writeText(text).catch((err) => reportError(`Copy failed: ${err.message}`));
  else document.execCommand("copy");
}

/** @param {number} delta @param {boolean} inServers @param {boolean} cycling */
function cycleServersOrTabs(delta, inServers, cycling) {
  if (!inServers) return cycleTab(delta, { cycling });
  const items = serverPanes();
  selectServer(items[(items.indexOf(state.serverFocus) + delta + items.length) % items.length], true);
}

/**
 * @param {string} id  an app-scope registry id
 * @param {{ cycling?: boolean }} [how]  cycling: a key chord with Ctrl held (keyboard.js sets it), so tab
 *   switches wait for Ctrl's release before focus mode folds groups. The menu never sets it: no
 *   key release follows a menu click.
 */
export function runAppAction(id, how = {}) {
  const { cycling = false } = how;
  if (id === "copy") return copySelection();
  // Nothing acts behind a modal dialog.
  if (document.querySelector("dialog[open]")) return;
  const inServers =
    serverDrawer.open &&
    serverPanes().some((p) => p.el.contains(document.activeElement) || p.serverTab.el.contains(document.activeElement));
  const pane = inServers ? state.serverFocus : state.activeTab?.focus;
  const goto = /^goto-tab-(\d)$/.exec(id);
  if (goto) return gotoTab(Number(goto[1]));
  switch (id) {
    case "new-tab":
      addTabBtn.click();
      break;
    case "close-tab":
      if (inServers && pane) removePane(pane);
      else if (state.activeTab) closeTab(state.activeTab);
      break;
    case "close-pane":
      if (pane) removePane(pane);
      break;
    case "edit-launchers":
      openConfigEditor({ mode: "launchers" });
      break;
    case "edit-servers":
      openConfigEditor({ mode: "servers" });
      break;
    case "toggle-workspace":
      applyCollapsed(!isTreeCollapsed());
      break;
    case "toggle-servers":
      if (serverDrawer.open && inServers) serverDrawer.querySelector("summary").focus();
      serverDrawer.open = !serverDrawer.open;
      break;
    case "start-server":
      serverDrawer.open = true;
      serverStart.focus();
      serverStart.showPicker();
      break;
    case "split-right":
    case "split-down":
      if (pane && !inServers) void splitPane(pane, id === "split-right" ? "row" : "col");
      break;
    case "next-tab":
    case "next-tab-alt":
      cycleServersOrTabs(1, inServers, cycling);
      break;
    case "previous-tab":
    case "previous-tab-alt":
      cycleServersOrTabs(-1, inServers, cycling);
      break;
    case "goto-last-tab":
      gotoTab(9);
      break;
  }
}

export function initDesktopActions() {
  window.addEventListener(DESKTOP_ACTION_EVENT, (event) => {
    if (event instanceof CustomEvent && typeof event.detail === "string") runAppAction(event.detail);
  });
}
