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
/** @type {{ id: string, label: string, dir: string, available: boolean, running: string | null }[]} */
let serverSpecs = [];
let serverShellAccess = false;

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
    // A 409 is a conflict trying again cannot fix (another copy runs, this copy already runs, or its
    // command changed); its message says what to do, so the banner does not offer a retry.
    const message = String(err.message).replace(/\.$/, "");
    showBanner(pane, `Relaunch failed: ${message}.${err.status === 409 ? "" : " Tap to try again."}`);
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
  } catch {
    /* Invalid saved views do not prevent attaching the running servers below. */
  }
  // Every server still running gets its view back, saved or not: a restart (or a view lost with
  // the browser's storage) never leaves a running command without a way to see it. A server that
  // exited is shown again only when its view was saved, so dead sessions do not pile up.
  let attached = false;
  for (const t of state.terminals) {
    if (isServerTerminal(t) && !t.exited && !state.panes.has(paneKey(KIND_TMUX, t.name))) {
      addServer(t.name, t.label);
      attached = true;
    }
  }
  try {
    const active = state.panes.get(paneKey(KIND_TMUX, store.get(KEYS.serversActive)));
    if (active?.server) state.serverFocus = active;
  } catch {
    /* The saved selection is a convenience. */
  }
  renderServers();
  // Saved views that were not found (terminals off on a LAN bind, an empty tmux) stay saved for a
  // later launch; only a restore that added views records them.
  if (attached) saveServers();
}

/**
 * Whether a server command has a live session: the same test as the server's (`runningServer` in
 * servers-api.mjs: that command, in its directory), read from the last terminal poll, or from the
 * server's own answer when the poll failed.
 */
function isRunning(spec) {
  if (!state.terminalsOk) return spec.running !== null;
  return state.terminals.some((t) => isServerTerminal(t) && !t.exited && t.launcher === spec.id && t.dir === spec.dir);
}

const RUNNING_NOTE = " (running: show it)";
/** @param {{ available: boolean }} spec @param {boolean} running */
const optionNote = (spec, running) => (running ? RUNNING_NOTE : spec.available ? "" : " (unavailable)");

/**
 * Brings the Start server options in line with what is running. Only text and disabled state
 * change, so an open picker is not rebuilt under the pointer. A running command stays choosable:
 * choosing it shows the running session instead of starting a second copy.
 */
export function updateServerOptions() {
  for (const option of serverStart.options) {
    const spec = serverSpecs.find((s) => s.id === option.value);
    if (!spec) continue;
    const running = isRunning(spec);
    const text = `${spec.label}${optionNote(spec, running)}`;
    const disabled = !serverShellAccess || (!spec.available && !running);
    if (option.text !== text) option.text = text;
    if (option.disabled !== disabled) option.disabled = disabled;
  }
}

async function refreshServerCommands() {
  try {
    const serverInfo = await getJson("/api/servers");
    serverSpecs = serverInfo.servers;
    serverShellAccess = Boolean(serverInfo.shellAccess);
    serverStart.replaceChildren(
      new Option("Start server…", ""),
      ...serverSpecs.map((spec) => new Option(spec.label, spec.id)),
    );
    updateServerOptions();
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
    selectServer(pane);
    // A command that was already running is shown, never started twice.
    serverStatus(body.running ? `${body.label} was already running; showing it.` : "");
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
