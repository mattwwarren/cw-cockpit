// The three polls that feed the rail, the tabs and the tree: Claude agents, cw, cockpit terminals.
import { getJson } from "../core/api.js";
import { errEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { settleAgentsPoll, settleCwPoll } from "../lib/board/input.js";
import { projectBoardList } from "../lib/board/list.js";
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
let agentsSlice = { watermark: 0, agents: state.agents, agentsOk: false, agentsSettled: false, agentPoll: null };
let cwSlice = { watermark: 0, cw: state.cw, boardPoll: null, cwPoll: null };

async function pollAgents() {
  const requestOrdinal = ++nextAgentsOrdinal;
  let settlement;
  try {
    settlement = { requestOrdinal, body: await getJson("/api/agents", { useResponseError: true }) };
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
    tryRestore();
  } else {
    invalidateRail();
    updateTabs();
    errEl.textContent = `agents poll failed: ${state.agentPoll.error}`;
    tryRestore();
  }
}

async function pollCw() {
  const requestOrdinal = ++nextCwOrdinal;
  let settlement;
  try {
    settlement = { requestOrdinal, body: await getJson("/api/cw") };
  } catch (e) {
    settlement = { requestOrdinal, error: e.message || "cw unavailable" };
  }
  cwSlice = settleCwPoll(cwSlice, settlement);
  if (!cwSlice.renderRail) return;
  state.cw = cwSlice.cw;
  state.boardPoll = cwSlice.boardPoll;
  if (cwSlice.publishBoard) {
    const accepted =
      cwSlice.boardPoll.latest?.requestOrdinal === cwSlice.boardPoll.requestOrdinal
        ? cwSlice.boardPoll.latest.board
        : null;
    state.boardProjection = projectBoardList(state.boardProjection, {
      board: accepted,
      outcome: cwSlice.boardPoll.outcome,
      selectedKey: state.boardSelection,
    });
    if (state.boardProjection.departed.length) {
      const loss = state.boardProjection.departed[0];
      if (!state.panes.get(BOARD_KEY)?.tab)
        state.boardLossAnnouncement = `Ticket ${loss.ticketId} for ${loss.client} is no longer on the board.`;
      state.boardSelection = null;
    }
  }
  if (cwSlice.publishBoard) window.dispatchEvent(new Event(CW_BOARD_POLLED_EVENT));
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
