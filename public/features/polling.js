// The three polls that feed the rail, the tabs and the tree: Claude agents, cw, cockpit terminals.
import { getJson } from "../core/api.js";
import { errEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { settleAgentsPoll, settleCwPoll } from "../lib/board/input.js";
import { AGENTS_POLLED_EVENT, CW_BOARD_POLLED_EVENT, TERMINALS_POLLED_EVENT } from "../lib/events.js";
import { BOARD_KEY } from "../lib/layout.js";
import { cleanEnded } from "../lib/resume.js";
import { tryRestore } from "./persistence.js";
import { invalidateRail, renderCwStatus, renderList } from "./rail.js";
import { restoreServers, updateServerOptions } from "./servers.js";
import { refreshTabGroups } from "./tab-groups.js";
import { updateTabs } from "./tabs.js";
import { updateTreeTerminalCounts } from "./tree.js";

let nextAgentsOrdinal = 0;
let nextCwOrdinal = 0;
const pendingAgents = new Set();
const pendingCw = new Set();
let agentsSlice = {
  watermark: 0,
  agents: state.agents,
  agentsOk: state.agentsOk,
  agentsSettled: state.agentsSettled,
  agentPoll: state.agentPoll,
};
let cwSlice = { watermark: 0, cw: state.cw, boardPoll: state.boardPoll, cwPoll: state.cwPoll };

async function pollAgentsRead(path) {
  const requestOrdinal = ++nextAgentsOrdinal;
  let settlement;
  try {
    settlement = { requestOrdinal, body: await getJson(path, { useResponseError: true }) };
  } catch (e) {
    settlement = { requestOrdinal, error: e.message || "agents unavailable" };
  }
  agentsSlice = settleAgentsPoll(agentsSlice, settlement);
  if (!agentsSlice.publishAgents) return;
  state.agents = agentsSlice.agents;
  state.agentsOk = agentsSlice.agentsOk;
  state.agentsSettled = agentsSlice.agentsSettled;
  state.agentPoll = agentsSlice.agentPoll;
  window.dispatchEvent(new Event(AGENTS_POLLED_EVENT));
  if (agentsSlice.agentsOk) {
    errEl.textContent = "";
    renderList();
    updateTabs();
  } else {
    invalidateRail();
    updateTabs();
    errEl.textContent = `agents poll failed: ${state.agentPoll.error}`;
  }
  if (agentsSlice.tryRestore) tryRestore();
}

async function pollCwRead(path) {
  const requestOrdinal = ++nextCwOrdinal;
  let settlement;
  try {
    settlement = { requestOrdinal, body: await getJson(path) };
  } catch (e) {
    settlement = { requestOrdinal, error: e.message || "cw unavailable" };
  }
  cwSlice = settleCwPoll(cwSlice, settlement, state.boardSelection);
  if (!cwSlice.renderRail) return;
  if (cwSlice.boardPoll.latest) cwSlice.boardPoll.latest.receivedAt = performance.now();
  state.cw = cwSlice.cw;
  state.cwPoll = cwSlice.cwPoll;
  state.boardPoll = cwSlice.boardPoll;
  if (cwSlice.publishBoard) {
    const [loss] = state.boardPoll.departed;
    if (loss) {
      if (!state.panes.get(BOARD_KEY)?.tab)
        state.boardLossAnnouncement = `Ticket ${loss.ticketId} for ${loss.client} is no longer on the board.`;
      state.boardSelection = null;
    }
    window.dispatchEvent(new Event(CW_BOARD_POLLED_EVENT));
  }
  renderCwStatus();
  renderList();
}

function tracked(set, task) {
  const request = task();
  set.add(request);
  return request.finally(() => set.delete(request));
}

function pollAgents(path = "/api/agents") {
  return tracked(pendingAgents, () => pollAgentsRead(path));
}
function pollCw(path = "/api/cw") {
  return tracked(pendingCw, () => pollCwRead(path));
}

export function refreshBoardNow() {
  return pollCw("/api/cw?wait=1");
}

export function refreshAgentsNow() {
  return pollAgents("/api/agents?fresh=1");
}

export async function waitForBoardRefreshes() {
  while (pendingCw.size) await Promise.all([...pendingCw]);
}

export async function waitForAgentsRefreshes() {
  while (pendingAgents.size) await Promise.all([...pendingAgents]);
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
