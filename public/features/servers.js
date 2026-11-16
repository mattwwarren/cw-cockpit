// The Servers drawer: configured server commands, run as cockpit terminals outside the work tabs.

import { getJson, postJson } from "../core/api.js";
import {
  ownTabs,
  serverConfigBtn,
  serverDrawer,
  serverMessage,
  serverStart,
  serverTabList,
  serverTabs,
  serverViews,
  tabBox,
} from "../core/dom.js";
import { LAN_TERMINALS_OFF, state } from "../core/state.js";
import { KEYS, store } from "../core/store.js";
import { MODES } from "../lib/config-doc.js";
import { isServerTerminal, KIND_TMUX } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { navigateKey } from "../lib/list-keys.js";
import { openConfigEditor } from "./config-editor/index.js";
import { createPane, focusPane, removePane, showBanner } from "./panes.js";
import { pollTerminals } from "./polling.js";

let serversRestored = false;
let serverLaunching = false;

export const serverPanes = () => [...state.panes.values()].filter((p) => p.server);

export function saveServers() {
  store.set(KEYS.servers, JSON.stringify(serverPanes().map((p) => ({ id: p.sid, label: p.label }))));
  store.set(KEYS.serversActive, state.serverFocus?.sid ?? "");
}

export function selectServer(pane, focusTab = false) {
  state.serverFocus = pane;
  pane.focusWhenMounted = false;
  renderServers();
  saveServers();
  if (focusTab) pane.serverTab.main.focus();
}

function serverStatus(text) {
  serverMessage.textContent = text;
  serverMessage.hidden = !text;
}

export function renderServers() {
  const items = serverPanes();
  for (const p of items) {
    const selected = p === state.serverFocus;
    p.el.hidden = !selected;
    p.el.classList.toggle("focused", selected);
    p.serverTab.el.classList.toggle("active", selected);
    p.serverTab.main.setAttribute("aria-selected", String(selected));
    p.serverTab.main.tabIndex = selected ? 0 : -1;
  }
  ownTabs(
    serverTabList,
    items.map((p) => p.serverTab.main),
  );
  serverViews.hidden = !items.length;
}

export function addServer(id, label) {
  const existing = state.panes.get(paneKey(KIND_TMUX, id));
  if (existing) return existing;
  const pane = createPane({ kind: KIND_TMUX, id, label, dot: "" });
  pane.server = true;
  pane.el.querySelector(".movebtn")?.remove(); // server panes live in the drawer and never move
  const {
    box,
    main,
    dot,
    label: tabLabel,
    close,
  } = tabBox({ id: `server-tab-${id}`, dotClass: pane.dot.className, label });
  pane.el.id = `server-view-${id}`;
  main.setAttribute("aria-controls", pane.el.id);
  main.title = label;
  close.setAttribute("aria-label", `Close server view ${label}`);
  close.title = "Detach view; command keeps running";
  close.addEventListener("click", () => removePane(pane));
  main.addEventListener("click", () => selectServer(pane));
  main.addEventListener("keydown", (e) => {
    const items = serverPanes();
    const index = navigateKey(items.length, items.indexOf(pane), e.key, { wrap: true, horizontal: true });
    if (index === null) return;
    e.preventDefault();
    selectServer(items[index], true);
  });
  pane.serverTab = { el: box, main, dot, label: tabLabel };
  pane.el.setAttribute("role", "tabpanel");
  pane.el.setAttribute("aria-labelledby", main.id);
  serverTabs.append(box);
  state.serverFocus = pane;
  serverViews.append(pane.el);
  serverStatus("");
  renderServers();
  return pane;
}

export async function relaunchServer(pane) {
  if (pane.closed || pane.missing || !pane.serverExited || pane.serverRelaunching) return false;
  pane.serverRelaunching = true;
  pane.banner.disabled = true;
  showBanner(pane, "Relaunching server…");
  try {
    await postJson("/api/servers/relaunch", { name: pane.sid });
    pane.serverExited = false;
    await pollTerminals();
    return true;
  } catch (err) {
    showBanner(pane, `Relaunch failed: ${err.message}. Tap to try again.`);
    return false;
  } finally {
    pane.serverRelaunching = false;
    pane.banner.disabled = Boolean(pane.missing);
  }
}

export function restoreServers() {
  if (serversRestored) return;
  serversRestored = true;
  try {
    const saved = JSON.parse(store.get(KEYS.servers) ?? "[]");
    if (Array.isArray(saved)) {
      for (const spec of saved) {
        if (typeof spec?.id !== "string" || state.panes.has(paneKey(KIND_TMUX, spec.id))) continue;
        const live = state.terminals.find((t) => t.name === spec.id && isServerTerminal(t));
        if (live) addServer(live.name, live.label);
      }
    }
    const active = state.panes.get(paneKey(KIND_TMUX, store.get(KEYS.serversActive)));
    if (active?.server) state.serverFocus = active;
  } catch {
    /* Invalid saved views do not prevent starting a configured server. */
  }
  renderServers();
}

async function refreshServerCommands() {
  try {
    const serverInfo = await getJson("/api/servers");
    serverStart.replaceChildren(new Option("Start server…", ""));
    for (const spec of serverInfo.servers) {
      const option = new Option(`${spec.label}${spec.available ? "" : " (unavailable)"}`, spec.id);
      option.disabled = !spec.available || !serverInfo.shellAccess;
      serverStart.append(option);
    }
    serverStart.disabled = !serverInfo.shellAccess || !serverInfo.servers.length;
    if (!serverInfo.shellAccess) serverStatus(LAN_TERMINALS_OFF);
    else if (serverInfo.warnings?.length) serverStatus(serverInfo.warnings.join(" · "));
    else if (!serverInfo.servers.length)
      serverStatus("No server commands configured. Use Edit server commands to add them.");
    else if (!serverPanes().length)
      serverStatus("Choose Start server to run a configured command. Collapsing keeps commands running.");
    else serverStatus("");
  } catch (err) {
    serverStart.replaceChildren(new Option("Retry loading server commands…", ""), new Option("Retry", "__retry"));
    serverStatus(`Server commands unavailable: ${err.message}. Choose Retry to load them again.`);
    serverStart.disabled = false;
  }
}

async function startServer(id) {
  if (serverLaunching) return;
  serverLaunching = true;
  serverStart.value = "";
  serverStart.disabled = true;
  serverStatus("Starting server…");
  try {
    const body = await postJson("/api/servers/launch", { server: id });
    const pane = addServer(body.name, body.label);
    saveServers();
    await pollTerminals();
    focusPane(pane);
  } catch (err) {
    serverStatus(`Start failed: ${err.message}. Try Start server again.`);
    serverStart.focus();
  } finally {
    serverLaunching = false;
    serverStart.disabled = false;
  }
}

export function initServers() {
  serverDrawer.open = store.get(KEYS.serversOpen) === "1";
  serverDrawer.addEventListener("toggle", () => store.set(KEYS.serversOpen, serverDrawer.open ? "1" : "0"));
  serverStart.addEventListener("change", () => {
    const id = serverStart.value;
    if (id === "__retry") void refreshServerCommands();
    else if (id) void startServer(id);
  });
  serverConfigBtn.addEventListener("click", () => openConfigEditor({ mode: "servers" }));
  window.addEventListener(MODES.servers.savedEvent, () => void refreshServerCommands());
  renderServers();
  refreshServerCommands();
}
