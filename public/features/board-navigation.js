import { state } from "../core/state.js";
import { BOARD_REFRESH, boardRefreshProblem, boardRoleTarget, splitPlacement } from "../lib/board/navigation.js";
import { AGENT_MATCH, agentMatch } from "../lib/claude-agent.js";
import {
  BOARD_ACTION_EVENT,
  BOARD_MANUAL_ACTION,
  BOARD_MANUAL_CHANGED_EVENT,
  BOARD_SELECT_EVENT,
  BOARD_SELECTION_CHANGED_EVENT,
  PANE_CONNECTION_EVENT,
  PANE_DISPOSED_EVENT,
  WORK_TAB_DEACTIVATED_EVENT,
} from "../lib/events.js";
import { KIND_CLAUDE, KIND_TMUX, POLL_STATUS } from "../lib/kinds.js";
import { leavesOf } from "../lib/layout.js";
import { dotClass } from "../lib/sessions.js";
import {
  clearUnlinkedTicketActions,
  currentAgentMatch,
  manualLinks,
  setTicketActionStatus,
  updateManualOpenAvailability,
  verifiedPaneAvailability,
} from "./board-ticket-actions.js";
import { showActionMenu } from "./menu.js";
import { createPane, focusPane } from "./panes.js";
import {
  needsWaitedBoardRead,
  refreshAgentsNow,
  refreshBoardNow,
  refreshesPending,
  waitForRefreshes,
} from "./polling.js";
import { insertSplit, splitDividerWidth } from "./splits.js";
import { activateTab, createTab, focusExistingPane, isWorkPane } from "./tabs.js";

const sameBinding = (a, b) =>
  Boolean(
    a &&
      b &&
      a.key === b.key &&
      a.role === b.role &&
      a.bindingId === b.bindingId &&
      a.cwSessionId === b.cwSessionId &&
      a.surfaceRef === b.surfaceRef &&
      a.expectedSessionId === b.expectedSessionId &&
      a.generation === b.generation,
  );
const isTerminal = (pane) => pane.kind === KIND_TMUX || pane.kind === KIND_CLAUDE;

function canFocusManualPane(pane) {
  return (
    isWorkPane(pane) &&
    isTerminal(pane) &&
    !pane.ended &&
    pane.mounted &&
    pane.ws?.readyState === WebSocket.OPEN &&
    leavesOf(pane.tab.root).every((leaf) => !isTerminal(leaf) || leaf.mounted || leaf.ended)
  );
}

const selectedClient = (pane) => pane.rowNodes.get(pane.selected)?.ticket?.client;
const isCurrentSelection = (pane, key) =>
  isWorkPane(pane) && state.activeTab === pane.tab && pane.selected === key && state.boardSelection === key;
const boardRefreshMessages = {
  [BOARD_REFRESH.STALE]: "Squad board data is stale. Wait for it to update, then try again.",
  [BOARD_REFRESH.UNAVAILABLE]: "Squad board data is unavailable. Wait for it to recover, then try again.",
};
const blocksBoardOpen = (problem) => problem && problem !== BOARD_REFRESH.UNPAIRED;

function linkPicker(pane, key, client, invoking) {
  const epoch = pane.selectionEpoch;
  const returnFocus = () => (invoking?.isConnected ? invoking : (pane.rowNodes.get(key)?.button ?? pane.heading));
  const candidates = [...state.panes.values()].filter(canFocusManualPane);
  if (!candidates.length) {
    setTicketActionStatus(
      pane,
      key,
      "Open a work terminal or Claude pane, then choose Link orchestrator or Change again.",
    );
    invoking?.focus({ preventScroll: true });
    return;
  }
  const items = candidates.map((candidate) => {
    const tabLabel = candidate.tab.label.textContent ?? "";
    const label = tabLabel === candidate.label ? tabLabel : `${tabLabel} · ${candidate.label}`;
    return {
      label,
      onPick: () => {
        if (!isCurrentSelection(pane, key) || pane.selectionEpoch !== epoch || selectedClient(pane) !== client) return;
        if (!canFocusManualPane(candidate)) {
          setTicketActionStatus(pane, key, "That pane is no longer available. Choose another open work pane.");
          return returnFocus()?.focus({ preventScroll: true });
        }
        manualLinks.set(client, { pane: candidate, label: candidate.label });
        window.dispatchEvent(new CustomEvent(BOARD_MANUAL_CHANGED_EVENT, { detail: { pane } }));
        focusExistingPane(candidate);
      },
    };
  });
  showActionMenu({
    title: "Link orchestrator",
    x: invoking?.getBoundingClientRect().left ?? 20,
    y: invoking?.getBoundingClientRect().bottom ?? 20,
    items,
    returnFocus,
  });
}

function boardVerdict(poll, initial, now = performance.now()) {
  const problem = boardRefreshProblem(poll, now);
  if (blocksBoardOpen(problem)) return { problem };
  const target = boardRoleTarget(poll.latest.board, initial.key, initial.role);
  if (!sameBinding(initial, target)) return { problem: problem ? BOARD_REFRESH.UNAVAILABLE : BOARD_REFRESH.CHANGED };
  return { target, problem };
}

async function openVerified(pane, token) {
  const { key, role, selectionEpoch, binding: initial } = token;
  const roleLabel = role === "parent" ? "orchestrator" : "worker";
  const startedAt = performance.now();
  const initialProblem = boardRefreshProblem(state.boardPoll, startedAt);
  if (!initial || blocksBoardOpen(initialProblem))
    return setTicketActionStatus(
      pane,
      key,
      boardRefreshMessages[initialProblem] ??
        `A verified ${roleLabel} session is unavailable. Check again after the board updates.`,
    );
  setTicketActionStatus(pane, key, `Checking the ${roleLabel} session…`);
  const [boardRead, agentsRead] = await Promise.all([refreshBoardNow(), refreshAgentsNow()]);
  let waited;
  let current;
  let refreshProblem;
  for (;;) {
    if (!isCurrentSelection(pane, key) || pane.selectionEpoch !== selectionEpoch || pane.actionToken !== token) return;
    if (refreshesPending()) {
      await waitForRefreshes();
      continue;
    }
    const now = performance.now();
    const latest = boardVerdict(state.boardPoll, initial, now);
    const deliberate = boardVerdict(boardRead.accepted ? boardRead.poll : null, initial, now);
    const rejoined = waited && boardVerdict(waited.accepted ? waited.poll : null, initial, now);
    refreshProblem =
      token.boardProblem ?? [latest, deliberate, rejoined].find((read) => blocksBoardOpen(read?.problem))?.problem;
    // Rejoin the shared feed after the daemon settles, and after any overlapping ordinary board read.
    if (!refreshProblem && (!waited || needsWaitedBoardRead(waited))) {
      waited = await refreshBoardNow();
      continue;
    }
    // An intermediate unpaired snapshot can corroborate the displayed binding, but the latest
    // and final waited reads must both confirm it with a settled pair.
    refreshProblem ??= latest.problem || rejoined?.problem;
    // Both request sets are empty. Check the published evidence and navigate in this turn.
    current = latest.target;
    break;
  }
  const changed = `The ${roleLabel} session changed. Check the current details, then try again.`;
  if (refreshProblem)
    return setTicketActionStatus(
      pane,
      key,
      refreshProblem === BOARD_REFRESH.CHANGED
        ? changed
        : (boardRefreshMessages[refreshProblem] ?? boardRefreshMessages[BOARD_REFRESH.UNAVAILABLE]),
    );
  const verdict = currentAgentMatch(current);
  if (
    !agentsRead.accepted ||
    agentsRead.outcome.status !== POLL_STATUS.SUCCESS ||
    !verdict ||
    token.agentsProblem === POLL_STATUS.FAILURE
  )
    return setTicketActionStatus(
      pane,
      key,
      "The Claude session list is unavailable. Wait for it to recover, then try again.",
    );
  const deliberate = agentMatch(agentsRead.agents, current.surfaceRef, current.expectedSessionId);
  if (verdict.state !== AGENT_MATCH.LIVE || deliberate.state !== AGENT_MATCH.LIVE || token.agentsProblem) {
    const problem = token.agentsProblem ?? (verdict.state !== AGENT_MATCH.LIVE ? verdict.state : deliberate.state);
    const message =
      problem === AGENT_MATCH.CHANGED
        ? changed
        : problem === AGENT_MATCH.UNSUPPORTED
          ? `The ${roleLabel} session type cannot be opened from the Squad board.`
          : problem === AGENT_MATCH.ENDED
            ? `The ${roleLabel} session has ended. Check again after sessions update.`
            : `The ${roleLabel} session is unavailable to open. Check again after sessions update.`;
    return setTicketActionStatus(pane, key, message);
  }
  const { existing, message } = verifiedPaneAvailability(current);
  if (message) return setTicketActionStatus(pane, key, message);
  if (existing) {
    setTicketActionStatus(pane, key, "");
    focusExistingPane(existing);
    return;
  }
  const created = createPane({
    kind: KIND_CLAUDE,
    id: current.surfaceRef,
    expectedSessionId: current.expectedSessionId,
    label: current.label,
    dot: dotClass(verdict.agent),
  });
  setTicketActionStatus(pane, key, "");
  const tab = pane.tab;
  const bounds = pane.el.getBoundingClientRect();
  if (tab && splitPlacement(bounds.width, splitDividerWidth(), 360) === "split") {
    insertSplit(pane, created, "row");
    focusPane(created);
    activateTab(tab);
  } else {
    activateTab(createTab(created.node, created));
  }
}

export function initBoardNavigation(pane) {
  const select = (event) => {
    if (event.detail?.pane !== pane || pane.closed) return;
    const key = event.detail.key;
    if (!pane.rowNodes.has(key)) return;
    pane.selectionEpoch = (pane.selectionEpoch ?? 0) + 1;
    pane.actionToken = null;
    pane.selected = pane.selected === key ? null : key;
    state.boardSelection = pane.selected;
    window.dispatchEvent(new Event(BOARD_SELECTION_CHANGED_EVENT));
    pane.invalidate();
    pane.rowNodes.get(key)?.button.focus({ preventScroll: true });
  };
  const action = (event) => {
    const { pane: owner, key, role, button, binding } = event.detail ?? {};
    if (owner !== pane || !isCurrentSelection(pane, key)) return;
    const client = selectedClient(pane);
    if (!client) return;
    if (role === BOARD_MANUAL_ACTION.LINK || role === BOARD_MANUAL_ACTION.CHANGE)
      return linkPicker(pane, key, client, button);
    if (role === BOARD_MANUAL_ACTION.UNLINK) {
      manualLinks.delete(client);
      window.dispatchEvent(new CustomEvent(BOARD_MANUAL_CHANGED_EVENT, { detail: { pane } }));
      return pane.rowNodes.get(key)?.button.focus({ preventScroll: true });
    }
    if (role === BOARD_MANUAL_ACTION.OPEN) {
      const linked = manualLinks.get(client)?.pane;
      if (canFocusManualPane(linked) && focusExistingPane(linked)) return;
      setTicketActionStatus(pane, key, "That pane is no longer available. Choose another open work pane.");
      return;
    }
    if (pane.actionToken?.key === key && pane.actionToken.role === role) return;
    const token = { key, role, selectionEpoch: pane.selectionEpoch, binding, boardProblem: null, agentsProblem: null };
    pane.actionToken = token;
    void openVerified(pane, token).finally(() => {
      if (pane.actionToken === token) pane.actionToken = null;
    });
  };
  const deactivate = (event) => {
    if (event.detail?.tab !== pane.tab || !pane.actionToken) return;
    const { key } = pane.actionToken;
    pane.actionToken = null;
    setTicketActionStatus(pane, key, "");
  };
  // Keep the selected shortcut current while background board rendering is deferred.
  const manualChanged = () => {
    pane.invalidate();
    clearUnlinkedTicketActions(pane.rowNodes.get(pane.selected));
  };
  const connectionChanged = (event) => {
    const changed = event.detail?.pane;
    if (!changed) return;
    const row = pane.rowNodes.get(pane.selected);
    const linked = manualLinks.get(row?.ticket?.client);
    const parent = row?.ticket?.links?.targets?.parent;
    if (linked?.pane === changed) updateManualOpenAvailability(row.actions?.manualOpen, changed);
    if (linked?.pane === changed || (changed.kind === KIND_CLAUDE && parent?.surfaceRef === changed.sid))
      pane.invalidate();
  };
  window.addEventListener(BOARD_SELECT_EVENT, select);
  window.addEventListener(BOARD_ACTION_EVENT, action);
  window.addEventListener(PANE_DISPOSED_EVENT, manualChanged);
  window.addEventListener(PANE_CONNECTION_EVENT, connectionChanged);
  window.addEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
  window.addEventListener(WORK_TAB_DEACTIVATED_EVENT, deactivate);
  return {
    // Keep accepted contradictions for the whole attempt, even if a later poll recovers.
    observeBoard() {
      const token = pane.actionToken;
      if (!token?.binding) return;
      const { problem } = boardVerdict(state.boardPoll, token.binding);
      if (blocksBoardOpen(problem)) token.boardProblem ??= problem;
    },
    observeAgents() {
      const token = pane.actionToken;
      if (!token?.binding) return;
      const verdict = currentAgentMatch(token.binding);
      if (!verdict) token.agentsProblem = POLL_STATUS.FAILURE;
      else if (verdict.state !== AGENT_MATCH.LIVE) token.agentsProblem ??= verdict.state;
    },
    dispose() {
      window.removeEventListener(BOARD_SELECT_EVENT, select);
      window.removeEventListener(BOARD_ACTION_EVENT, action);
      window.removeEventListener(PANE_DISPOSED_EVENT, manualChanged);
      window.removeEventListener(PANE_CONNECTION_EVENT, connectionChanged);
      window.removeEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
      window.removeEventListener(WORK_TAB_DEACTIVATED_EVENT, deactivate);
    },
  };
}
