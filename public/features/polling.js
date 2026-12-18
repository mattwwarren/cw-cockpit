// The three polls that feed the rail, the tabs and the tree: Claude agents, cw, cockpit terminals.
import { getJson } from "../core/api.js";
import { errEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { CW_BOARD_QUERY, settleAgentsPoll, settleCwPoll } from "../lib/board/input.js";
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
let ordinaryBoardSettlements = 0;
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
  if (!agentsSlice.publishAgents) return { accepted: false };
  const result = { accepted: true, outcome: agentsSlice.agentPoll, agents: agentsSlice.agents };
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
  return result;
}

async function pollCwRead(path, boardRequired = true) {
  const requestOrdinal = ++nextCwOrdinal;
  const requestStartedAt = performance.now();
  let settlement;
  try {
    settlement = { requestOrdinal, boardRequired, body: await getJson(path) };
  } catch (e) {
    settlement = { requestOrdinal, boardRequired, error: e.message || "cw unavailable" };
  }
  const previousLatest = cwSlice.boardPoll.latest;
  cwSlice = settleCwPoll(cwSlice, settlement, state.boardSelection);
  if (!cwSlice.renderRail) return { accepted: false };
  const { boardPoll, publishBoard } = cwSlice;
  if (boardPoll.latest && boardPoll.latest !== previousLatest) {
    const generatedAt = Date.parse(cwSlice.cw.generatedAt);
    boardPoll.latest.generatedAt = Number.isFinite(generatedAt) ? generatedAt : null;
    boardPoll.latest.requestStartedAt = requestStartedAt;
  }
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
  }
  if (publishBoard || cwSlice.notifyBoard) window.dispatchEvent(new Event(CW_BOARD_POLLED_EVENT));
  renderCwStatus();
  renderList();
  return publishBoard ? { accepted: true, poll: boardPoll } : { accepted: false };
}

function tracked(set, task) {
  const request = task();
  set.add(request);
  return request.finally(() => set.delete(request));
}

function pollAgents(path = "/api/agents") {
  return tracked(pendingAgents, () => pollAgentsRead(path));
}
function pollCw() {
  return tracked(pendingCw, async () => {
    try {
      const boardRequired = Boolean(state.panes.get(BOARD_KEY)?.tab);
      return await pollCwRead(
        boardRequired ? "/api/cw" : `/api/cw?${CW_BOARD_QUERY.key}=${CW_BOARD_QUERY.omit}`,
        boardRequired,
      );
    } finally {
      ordinaryBoardSettlements++;
    }
  });
}

export async function refreshBoardNow() {
  const ordinarySettlementsAtStart = ordinaryBoardSettlements;
  const result = await tracked(pendingCw, () => pollCwRead("/api/cw?wait=1"));
  return { ...result, ordinarySettlementsAtStart };
}

export function refreshAgentsNow() {
  return pollAgents("/api/agents?fresh=1");
}

export const refreshesPending = () => pendingCw.size > 0 || pendingAgents.size > 0;
export const waitForRefreshes = () => Promise.all([...pendingCw, ...pendingAgents]);

// A regular read can return while its server-side sources are still refreshing.
export const needsWaitedBoardRead = (read) => ordinaryBoardSettlements !== read.ordinarySettlementsAtStart;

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
