import { state } from "../core/state.js";
import { boardRefreshProblem, splitPlacement, verifiedRoleTarget } from "../lib/board/navigation.js";
import { AGENT_MATCH, agentMatch } from "../lib/claude-agent.js";
import {
  BOARD_ACTION_EVENT,
  BOARD_MANUAL_CHANGED_EVENT,
  BOARD_SELECT_EVENT,
  PANE_CONNECTION_EVENT,
  PANE_DISPOSED_EVENT,
} from "../lib/events.js";
import { KIND_CLAUDE, KIND_TMUX, POLL_STATUS } from "../lib/kinds.js";
import { leavesOf, paneKey } from "../lib/layout.js";
import { renderBoardList } from "./board-list.js";
import { manualLinks, setTicketActionStatus } from "./board-ticket-actions.js";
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
  stale: "Squad board data is stale. Wait for it to update, then try again.",
  unavailable: "Squad board data is unavailable. Wait for it to recover, then try again.",
};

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

function boardVerdict(poll, initial, now) {
  const problem = boardRefreshProblem(poll, now);
  if (problem) return { problem };
  const target = verifiedRoleTarget(poll, initial.key, initial.role, now);
  return sameBinding(initial, target) ? { target } : { problem: "changed" };
}

async function openVerified(pane, token) {
  const { key, role, selectionEpoch } = token;
  const roleLabel = role === "parent" ? "orchestrator" : "worker";
  const startedAt = performance.now();
  const initial = verifiedRoleTarget(state.boardPoll, key, role, startedAt);
  if (!initial)
    return setTicketActionStatus(
      pane,
      key,
      boardRefreshMessages[boardRefreshProblem(state.boardPoll, startedAt)] ??
        `A verified ${roleLabel} session is unavailable. Check again after the board updates.`,
    );
  setTicketActionStatus(pane, key, `Checking the ${roleLabel} session…`);
  const [boardRead, agentsRead] = await Promise.all([refreshBoardNow(), refreshAgentsNow()]);
  let waited = boardRead;
  let current;
  let refreshProblem;
  for (;;) {
    if (!isCurrentSelection(pane, key) || pane.selectionEpoch !== selectionEpoch || pane.actionToken !== token) return;
    if (refreshesPending()) {
      await waitForRefreshes();
      continue;
    }
    const now = performance.now();
    const deliberate = boardVerdict(boardRead.accepted ? boardRead.poll : null, initial, now);
    const rejoined =
      waited === boardRead ? deliberate : boardVerdict(waited.accepted ? waited.poll : null, initial, now);
    const waitedProblem = deliberate.problem ?? rejoined.problem;
    if (!waitedProblem && needsWaitedBoardRead(waited)) {
      waited = await refreshBoardNow();
      continue;
    }
    // Both request sets are empty. Check the published evidence and navigate in this turn.
    const latest = boardVerdict(state.boardPoll, initial, now);
    refreshProblem = latest.problem ?? waitedProblem;
    current = latest.target;
    break;
  }
  const changed = `The ${roleLabel} session changed. Check the current details, then try again.`;
  if (refreshProblem)
    return setTicketActionStatus(
      pane,
      key,
      refreshProblem === "changed" ? changed : boardRefreshMessages[refreshProblem],
    );
  if (
    !agentsRead.accepted ||
    agentsRead.outcome.status !== POLL_STATUS.SUCCESS ||
    !state.agentsOk ||
    state.agentPoll.status !== POLL_STATUS.SUCCESS
  )
    return setTicketActionStatus(
      pane,
      key,
      "The Claude session list is unavailable. Wait for it to recover, then try again.",
    );
  const verdict = agentMatch(state.agents, current.surfaceRef, current.expectedSessionId);
  const deliberate = agentMatch(agentsRead.agents, current.surfaceRef, current.expectedSessionId);
  if (verdict.state !== AGENT_MATCH.LIVE || deliberate.state !== AGENT_MATCH.LIVE) {
    const problem = verdict.state !== AGENT_MATCH.LIVE ? verdict.state : deliberate.state;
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
  const existing = state.panes.get(paneKey(KIND_CLAUDE, current.surfaceRef));
  if (existing) {
    const tabLabel = existing.tab?.label.textContent;
    const view = tabLabel && tabLabel !== existing.label ? `${tabLabel} · ${existing.label}` : existing.label;
    if (!isWorkPane(existing) || existing.expectedSessionId !== current.expectedSessionId)
      return setTicketActionStatus(
        pane,
        key,
        `${view} is using this session reference. Close that pane, then try again.`,
      );
    if (existing.ws?.readyState === WebSocket.CONNECTING)
      return setTicketActionStatus(pane, key, `${view} is connecting. Wait for it to finish, then try again.`);
    if (existing.mounted && existing.ws?.readyState !== WebSocket.OPEN)
      return setTicketActionStatus(
        pane,
        key,
        `${view} is disconnected. Use its banner to reattach, or close that pane and try again.`,
      );
    setTicketActionStatus(pane, key, "");
    focusExistingPane(existing);
    return;
  }
  const created = createPane({
    kind: KIND_CLAUDE,
    id: current.surfaceRef,
    expectedSessionId: current.expectedSessionId,
    label: current.label,
    dot: verdict.agent.state === "working" ? "working" : "",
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
    pane.selectionEpoch = (pane.selectionEpoch ?? 0) + 1;
    pane.actionToken = null;
    pane.selected = pane.selected === key ? null : key;
    state.boardSelection = pane.selected;
    window.dispatchEvent(new Event("cockpit:board-selection-changed"));
    renderBoardList(pane);
    pane.rowNodes.get(key)?.button.focus({ preventScroll: true });
  };
  const action = (event) => {
    const { pane: owner, key, role, button } = event.detail ?? {};
    if (owner !== pane || !isCurrentSelection(pane, key)) return;
    const client = selectedClient(pane);
    if (!client) return;
    if (role === "link" || role === "link-change") return linkPicker(pane, key, client, button);
    if (role === "unlink") {
      manualLinks.delete(client);
      window.dispatchEvent(new CustomEvent(BOARD_MANUAL_CHANGED_EVENT, { detail: { pane } }));
      return pane.rowNodes.get(key)?.button.focus({ preventScroll: true });
    }
    if (role === "manual-open") {
      const linked = manualLinks.get(client)?.pane;
      if (canFocusManualPane(linked) && focusExistingPane(linked)) return;
      setTicketActionStatus(pane, key, "That pane is no longer available. Choose another open work pane.");
      return;
    }
    if (pane.actionToken?.key === key && pane.actionToken.role === role) return;
    const token = { key, role, selectionEpoch: pane.selectionEpoch };
    pane.actionToken = token;
    void openVerified(pane, token).finally(() => {
      if (pane.actionToken === token) pane.actionToken = null;
    });
  };
  const disposed = (event) => {
    for (const [client, linked] of manualLinks) if (linked.pane === event.detail?.pane) manualLinks.delete(client);
    renderBoardList(pane);
  };
  const manualChanged = () => renderBoardList(pane);
  const connectionChanged = (event) => {
    if (manualLinks.get(selectedClient(pane))?.pane === event.detail?.pane) renderBoardList(pane);
  };
  window.addEventListener(BOARD_SELECT_EVENT, select);
  window.addEventListener(BOARD_ACTION_EVENT, action);
  window.addEventListener(PANE_DISPOSED_EVENT, disposed);
  window.addEventListener(PANE_CONNECTION_EVENT, connectionChanged);
  window.addEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
  return () => {
    window.removeEventListener(BOARD_SELECT_EVENT, select);
    window.removeEventListener(BOARD_ACTION_EVENT, action);
    window.removeEventListener(PANE_DISPOSED_EVENT, disposed);
    window.removeEventListener(PANE_CONNECTION_EVENT, connectionChanged);
    window.removeEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
  };
}
