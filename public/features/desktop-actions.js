// Native menu actions enter through a fixed event, without exposing Node or IPC to the page.
import { addTabBtn, openConfigEditor, reportError, serverDrawer, serverStart } from "../core/dom.js";
import { state } from "../core/state.js";
import { splitPane } from "./launch.js";
import { removePane } from "./panes.js";
import { selectServer, serverPanes } from "./servers.js";
import { visibleTabs } from "./tab-groups.js";
import { activateTab, closeTab } from "./tabs.js";
import { applyCollapsed } from "./tree.js";

export function initDesktopActions() {
  window.addEventListener("cockpit:desktop-action", (event) => {
    if (event instanceof CustomEvent && event.detail === "copy") {
      const selected = [...state.panes.values()].find((p) => p.el.contains(document.activeElement));
      const text = selected?.term.getSelection();
      if (text) void navigator.clipboard.writeText(text).catch((err) => reportError(`Copy failed: ${err.message}`));
      else document.execCommand("copy");
      return;
    }
    if (!(event instanceof CustomEvent) || document.querySelector("dialog[open]")) return;
    const inServers =
      serverDrawer.open &&
      serverPanes().some(
        (p) => p.el.contains(document.activeElement) || p.serverTab.el.contains(document.activeElement),
      );
    const pane = inServers ? state.serverFocus : state.activeTab?.focus;
    switch (event.detail) {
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
        openConfigEditor();
        break;
      case "edit-servers":
        Reflect.get(window, "CockpitServerConfigEditor")?.open();
        break;
      case "toggle-workspace":
        applyCollapsed(!document.body.classList.contains("tree-collapsed"));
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
        if (pane && !inServers) void splitPane(pane, event.detail === "split-right" ? "row" : "col");
        break;
      case "next-tab":
      case "previous-tab": {
        const delta = event.detail === "next-tab" ? 1 : -1;
        if (inServers) {
          const items = serverPanes();
          selectServer(items[(items.indexOf(state.serverFocus) + delta + items.length) % items.length], true);
        } else if (visibleTabs().length) {
          const items = visibleTabs();
          activateTab(items[(items.indexOf(state.activeTab) + delta + items.length) % items.length]);
        }
        break;
      }
    }
  });
}
