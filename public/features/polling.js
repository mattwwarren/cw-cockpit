// The three polls that feed the rail, the tabs and the tree: Claude agents, cw, cockpit terminals.
import { getJson } from "../core/api.js";
import { errEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { TERMINALS_POLLED_EVENT } from "../lib/events.js";
import { cleanEnded } from "../lib/resume.js";
import { tryRestore } from "./persistence.js";
import { invalidateRail, renderCwStatus, renderList } from "./rail.js";
import { restoreServers, updateServerOptions } from "./servers.js";
import { refreshTabGroups } from "./tab-groups.js";
import { updateTabs } from "./tabs.js";
import { updateTreeTerminalCounts } from "./tree.js";

async function pollAgents() {
  try {
    state.agents = await getJson("/api/agents");
    state.agentsOk = true;
    state.agentsSettled = true;
    errEl.textContent = "";
    renderList();
    updateTabs();
    tryRestore();
  } catch (e) {
    state.agentsOk = false;
    invalidateRail();
    updateTabs();
    errEl.textContent = `agents poll failed: ${e.message}`;
    state.agentsSettled = true;
    tryRestore();
  }
}

async function pollCw() {
  try {
    state.cw = await getJson("/api/cw");
  } catch (e) {
    state.cw = { ...state.cw, ready: false, stale: true, sources: { cockpit: { ok: false, error: e.message } } };
  }
  renderCwStatus();
  renderList();
}

export async function pollTerminals() {
  try {
    const body = await getJson("/api/terminals");
    state.terminals = body.terminals ?? [];
    state.ended = (body.ended ?? []).map(cleanEnded).filter((e) => e !== null);
    state.terminalsOk = true;
    state.terminalsSettled = true;
    updateTreeTerminalCounts();
    restoreServers();
    updateServerOptions();
    window.dispatchEvent(new Event(TERMINALS_POLLED_EVENT));
    renderList();
    updateTabs();
    tryRestore();
  } catch {
    // next poll; but the first attempt settling (even failed) lets restore proceed
    state.terminalsOk = false;
    state.terminalsSettled = true;
    updateTreeTerminalCounts();
    refreshTabGroups();
    updateServerOptions();
    tryRestore();
  }
}

export function startPolling() {
  pollAgents();
  pollCw();
  pollTerminals();
  setInterval(pollAgents, 3000);
  // The server caches cw and refreshes only when its data is older than the
  // interval, so polling this fast costs nothing extra.
  setInterval(pollCw, 5000);
  setInterval(pollTerminals, 5000);
}
