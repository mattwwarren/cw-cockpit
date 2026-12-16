import { state } from "../core/state.js";
import { agentMatch, boardRefreshProblem, splitPlacement, verifiedRoleTarget } from "../lib/board/navigation.js";
import {
  BOARD_ACTION_EVENT,
  BOARD_MANUAL_CHANGED_EVENT,
  BOARD_SELECT_EVENT,
  BOARD_TICKET_REMOVED_EVENT,
  PANE_CONNECTION_EVENT,
  PANE_DISPOSED_EVENT,
} from "../lib/events.js";
import { KIND_CLAUDE, KIND_TMUX, POLL_STATUS } from "../lib/kinds.js";
import { leavesOf, paneKey } from "../lib/layout.js";
import { renderBoardList } from "./board-list.js";
import { manualLinks, setTicketActionStatus } from "./board-ticket-actions.js";
import { showActionMenu } from "./menu.js";
import { createPane, focusPane } from "./panes.js";
import { refreshAgentsNow, refreshBoardNow, waitForAgentsRefreshes, waitForBoardRefreshes } from "./polling.js";
import { insertSplit, splitDividerWidth } from "./splits.js";
import { activateTab, createTab, focusExistingPane } from "./tabs.js";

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
const attempts = new Map();

function workPane(pane) {
  return (
    pane &&
    !pane.closed &&
    !pane.server &&
    pane.tab &&
    state.tabList.includes(pane.tab) &&
    leavesOf(pane.tab.root).includes(pane) &&
    leavesOf(pane.tab.root).every((leaf) => leaf.mounted) &&
    (pane.kind === KIND_TMUX || pane.kind === KIND_CLAUDE) &&
    pane.mounted &&
    pane.ws?.readyState === WebSocket.OPEN
  );
}

function linkPicker(pane, key, invoking) {
  const candidates = [...state.panes.values()].filter(workPane);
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
        if (!workPane(candidate) || state.boardSelection !== key || pane.closed) {
          setTicketActionStatus(pane, key, "That pane is no longer available. Choose another open work pane.");
          return invoking?.focus({ preventScroll: true });
        }
        manualLinks.set(key, { pane: candidate, label: candidate.label });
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
    returnFocus: () => (invoking?.isConnected ? invoking : null),
  });
}

async function openVerified({ pane, key, role }) {
  const roleLabel = role === "parent" ? "orchestrator" : "worker";
  const activeTab = state.activeTab;
  const selected = state.boardSelection;
  const epoch = pane.selectionEpoch;
  const token = pane.actionToken;
  const initial = verifiedRoleTarget(state.boardPoll, key, role);
  if (!initial)
    return setTicketActionStatus(
      pane,
      key,
      `A verified ${roleLabel} session is unavailable. Check again after the board updates.`,
    );
  setTicketActionStatus(pane, key, `Checking the ${roleLabel} session…`);
  await Promise.all([refreshBoardNow(), refreshAgentsNow()]);
  await Promise.all([waitForBoardRefreshes(), waitForAgentsRefreshes()]);
  if (
    pane.closed ||
    pane !== state.panes.get(pane.key) ||
    selected !== state.boardSelection ||
    selected !== key ||
    pane.selected !== key ||
    pane.selectionEpoch !== epoch ||
    pane.actionToken !== token ||
    state.activeTab !== activeTab
  )
    return;
  const refreshProblem = boardRefreshProblem(state.boardPoll);
  if (refreshProblem)
    return setTicketActionStatus(
      pane,
      key,
      refreshProblem === "stale"
        ? "Squad board data is stale. Wait for it to update, then try again."
        : "Squad board data is unavailable. Wait for it to recover, then try again.",
    );
  const current = verifiedRoleTarget(state.boardPoll, key, role);
  if (!sameBinding(initial, current))
    return setTicketActionStatus(
      pane,
      key,
      `The ${roleLabel} session changed. Check the current details, then try again.`,
    );
  if (!state.agentsOk || state.agentPoll.status !== POLL_STATUS.SUCCESS)
    return setTicketActionStatus(
      pane,
      key,
      "The Claude session list is unavailable. Wait for it to recover, then try again.",
    );
  const verdict = agentMatch(state.agents, current.surfaceRef, current.expectedSessionId);
  if (verdict.state !== "live") {
    const message =
      verdict.state === "changed"
        ? `The ${roleLabel} session changed. Check the current details, then try again.`
        : verdict.state === "unsupported"
          ? `The ${roleLabel} session type cannot be opened from the Squad board.`
          : verdict.state === "ended"
            ? `The ${roleLabel} session has ended. Check again after sessions update.`
            : `The ${roleLabel} session is unavailable to open. Check again after sessions update.`;
    return setTicketActionStatus(pane, key, message);
  }
  const existing = state.panes.get(paneKey(KIND_CLAUDE, current.surfaceRef));
  if (existing) {
    if (
      existing.closed ||
      existing.expectedSessionId !== current.expectedSessionId ||
      !existing.tab ||
      !state.tabList.includes(existing.tab)
    )
      return setTicketActionStatus(
        pane,
        key,
        `${existing.tab?.label.textContent ?? existing.label} is using this session reference. Close that pane, then try again.`,
      );
    const view = `${existing.tab.label.textContent} · ${existing.label}`;
    if (existing.ws?.readyState === WebSocket.CONNECTING)
      return setTicketActionStatus(pane, key, `${view} is connecting. Wait for it to finish, then try again.`);
    if (existing.ws?.readyState !== WebSocket.OPEN)
      return setTicketActionStatus(
        pane,
        key,
        `${view} is disconnected. Use its banner to reattach, or close that pane and try again.`,
      );
    setTicketActionStatus(pane, key, "");
    activateTab(existing.tab);
    focusPane(existing);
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
    if (owner !== pane || pane.closed || pane.selected !== key || state.boardSelection !== key) return;
    if (role === "link" || role === "link-change") return linkPicker(pane, key, button);
    if (role === "unlink") {
      manualLinks.delete(key);
      window.dispatchEvent(new CustomEvent(BOARD_MANUAL_CHANGED_EVENT, { detail: { pane } }));
      return pane.rowNodes.get(key)?.button.focus({ preventScroll: true });
    }
    if (role === "manual-open") {
      const linked = manualLinks.get(key)?.pane;
      if (workPane(linked) && focusExistingPane(linked)) return;
      setTicketActionStatus(pane, key, "That pane is no longer available. Choose another open work pane.");
      return;
    }
    const attemptKey = JSON.stringify([key, role]);
    if (attempts.has(attemptKey)) return attempts.get(attemptKey);
    const token = { key, role, selectionEpoch: pane.selectionEpoch };
    pane.actionToken = token;
    const attempt = openVerified({ pane, key, role }).finally(() => attempts.delete(attemptKey));
    attempts.set(attemptKey, attempt);
  };
  const disposed = (event) => {
    for (const [key, linked] of manualLinks) if (linked.pane === event.detail?.pane) manualLinks.delete(key);
    renderBoardList(pane);
  };
  const manualChanged = () => renderBoardList(pane);
  const connectionChanged = (event) => {
    if (manualLinks.get(pane.selected)?.pane === event.detail?.pane) renderBoardList(pane);
  };
  const ticketRemoved = (event) => {
    if (event.detail?.pane !== pane) return;
    manualLinks.delete(event.detail.key);
  };
  window.addEventListener(BOARD_SELECT_EVENT, select);
  window.addEventListener(BOARD_ACTION_EVENT, action);
  window.addEventListener(PANE_DISPOSED_EVENT, disposed);
  window.addEventListener(PANE_CONNECTION_EVENT, connectionChanged);
  window.addEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
  window.addEventListener(BOARD_TICKET_REMOVED_EVENT, ticketRemoved);
  return () => {
    window.removeEventListener(BOARD_SELECT_EVENT, select);
    window.removeEventListener(BOARD_ACTION_EVENT, action);
    window.removeEventListener(PANE_DISPOSED_EVENT, disposed);
    window.removeEventListener(PANE_CONNECTION_EVENT, connectionChanged);
    window.removeEventListener(BOARD_MANUAL_CHANGED_EVENT, manualChanged);
    window.removeEventListener(BOARD_TICKET_REMOVED_EVENT, ticketRemoved);
  };
}
