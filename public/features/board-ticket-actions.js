import { el } from "../core/dom.js";
import { state } from "../core/state.js";
import { observedRoleTarget, verifiedRoleTarget } from "../lib/board/navigation.js";
import { AGENT_MATCH, agentMatch } from "../lib/claude-agent.js";
import {
  BOARD_ACTION_EVENT,
  BOARD_MANUAL_ACTION,
  BOARD_MANUAL_CHANGED_EVENT,
  PANE_CONNECTION_EVENT,
  PANE_DISPOSED_EVENT,
} from "../lib/events.js";
import { KIND_CLAUDE, POLL_STATUS } from "../lib/kinds.js";
import { paneKey } from "../lib/layout.js";
import { isWorkPane } from "./tabs.js";

const roles = [
  ["parent", "orchestrator"],
  ["worker", "worker"],
];
export const manualLinks = new Map();
function clearPaneLinks(pane) {
  const before = manualLinks.size;
  for (const [client, linked] of manualLinks) if (linked.pane === pane) manualLinks.delete(client);
  return before !== manualLinks.size;
}
window.addEventListener(PANE_DISPOSED_EVENT, (event) => {
  if (event instanceof CustomEvent) clearPaneLinks(event.detail?.pane);
});
window.addEventListener(PANE_CONNECTION_EVENT, (event) => {
  const pane = event instanceof CustomEvent ? event.detail?.pane : null;
  if (pane?.ended && clearPaneLinks(pane)) window.dispatchEvent(new Event(BOARD_MANUAL_CHANGED_EVENT));
});

export function currentAgentMatch(target) {
  return state.agentsOk && state.agentPoll.status === POLL_STATUS.SUCCESS
    ? agentMatch(state.agents, target.surfaceRef, target.expectedSessionId)
    : null;
}

export function verifiedPaneAvailability(target) {
  const existing = state.panes.get(paneKey(KIND_CLAUDE, target.surfaceRef));
  if (!existing) return {};
  const tabLabel = existing.tab?.label.textContent;
  const view = tabLabel && tabLabel !== existing.label ? `${tabLabel} · ${existing.label}` : existing.label;
  if (!isWorkPane(existing) || existing.expectedSessionId !== target.expectedSessionId)
    return { message: `${view} is using this session reference. Close that pane, then try again.` };
  if (existing.ws?.readyState === WebSocket.CONNECTING)
    return { message: `${view} is connecting. Wait for it to finish, then try again.` };
  if (existing.mounted && existing.ws?.readyState !== WebSocket.OPEN)
    return { message: `${view} is disconnected. Use its banner to reattach, or close that pane and try again.` };
  return { existing };
}

export function updateManualOpenAvailability(button, pane) {
  if (button) button.disabled = pane.closed || !pane.mounted || pane.ws?.readyState !== WebSocket.OPEN;
}

export function clearUnlinkedTicketActions(row) {
  const actions = row?.actions;
  if (!actions?.manualLabel || manualLinks.has(row.ticket?.client)) return;
  actions.manualLabel.remove();
  actions.manualOpen.remove();
  actions.change.remove();
  actions.unlink.remove();
}

export function updateTicketActions(pane, row) {
  const { details } = row;
  let actions = row.actions;
  if (!actions) {
    const term = el("span", "board-action-title", "Sessions");
    const value = el("div", "board-actions");
    actions = { term, value, buttons: new Map(), status: el("span", "board-action-status") };
    value.setAttribute("role", "group");
    value.setAttribute("aria-label", "Ticket sessions");
    value.append(actions.status);
    details.append(term, value);
    row.actions = actions;
  }
  const ticket = row.ticket;
  const links = ticket?.links;
  for (const [role, label] of roles) {
    let button = actions.buttons.get(role);
    if (!button) {
      button = el("button", "board-session-action");
      button.type = "button";
      button.dataset.role = role;
      button.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role, pane, binding: observedRoleTarget(row.ticket, role, row.generation) },
          }),
        ),
      );
      actions.buttons.set(role, button);
    }
    const identity = links?.current?.[role];
    button.textContent = identity?.label ? `Open ${label}: ${identity.label}` : `Open ${label}`;
    button.disabled =
      state.boardPoll.outcome.status === POLL_STATUS.UNSETTLED || !observedRoleTarget(ticket, role, row.generation);
    if (details.hidden) button.remove();
    else if (!button.isConnected) actions.value.insertBefore(button, actions.status);
  }
  const parentTarget = details.hidden ? null : verifiedRoleTarget(state.boardPoll, row.key, "parent");
  const parentAvailable =
    parentTarget &&
    currentAgentMatch(parentTarget)?.state === AGENT_MATCH.LIVE &&
    !verifiedPaneAvailability(parentTarget).message;
  if (!parentAvailable) {
    if (!actions.link) {
      actions.link = el("button", "board-session-action");
      actions.link.type = "button";
      actions.link.textContent = "Link orchestrator";
      actions.link.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: BOARD_MANUAL_ACTION.LINK, pane, button: actions.link },
          }),
        ),
      );
    }
    actions.link.hidden = details.hidden;
    if (!actions.link.isConnected) actions.value.insertBefore(actions.link, actions.status);
  } else if (actions.link) actions.link.remove();
  const linked = manualLinks.get(ticket?.client);
  if (linked) {
    if (!actions.manualLabel) {
      actions.manualLabel = el("span", "board-manual-label");
      actions.manualOpen = el("button", "board-session-action");
      actions.manualOpen.type = "button";
      actions.manualOpen.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: BOARD_MANUAL_ACTION.OPEN, pane, button: actions.manualOpen },
          }),
        ),
      );
      actions.change = el("button", "board-session-action");
      actions.change.type = "button";
      actions.change.textContent = "Change";
      actions.change.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: BOARD_MANUAL_ACTION.CHANGE, pane, button: actions.change },
          }),
        ),
      );
      actions.unlink = el("button", "board-session-action");
      actions.unlink.type = "button";
      actions.unlink.textContent = "Unlink";
      actions.unlink.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: BOARD_MANUAL_ACTION.UNLINK, pane, button: actions.unlink },
          }),
        ),
      );
    }
    actions.manualLabel.textContent = `Linked by you: ${linked.label}`;
    actions.manualOpen.textContent = `Open linked pane: ${linked.label}`;
    updateManualOpenAvailability(actions.manualOpen, linked.pane);
    actions.manualLabel.hidden = details.hidden;
    actions.change.hidden = details.hidden;
    actions.unlink.hidden = details.hidden;
    if (!actions.manualLabel.isConnected)
      actions.value.append(actions.manualLabel, actions.manualOpen, actions.change, actions.unlink);
  } else {
    clearUnlinkedTicketActions(row);
  }
}

export function setTicketActionStatus(pane, key, text) {
  if (pane.closed) return;
  if (text) pane.actionStatus.set(key, text);
  else pane.actionStatus.delete(key);
  if (pane.selected === key) pane.actionNotice = text;
  pane.invalidate();
}
