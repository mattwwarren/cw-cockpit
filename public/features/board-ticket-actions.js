import { el } from "../core/dom.js";
import { state } from "../core/state.js";
import { AGENT_MATCH, agentMatch } from "../lib/claude-agent.js";
import { BOARD_ACTION_EVENT } from "../lib/events.js";

const roles = [
  ["parent", "orchestrator"],
  ["worker", "worker"],
];
export const manualLinks = new Map();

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
            detail: { key: row.key, role, pane, button },
          }),
        ),
      );
      actions.buttons.set(role, button);
    }
    const identity = links?.current?.[role];
    const target = links?.targets?.[role];
    button.textContent = identity?.label ? `Open ${label}: ${identity.label}` : `Open ${label}`;
    button.disabled = !identity || !target || links?.stale !== false;
    if (details.hidden) button.remove();
    else if (!button.isConnected) actions.value.insertBefore(button, actions.status);
  }
  const parentTarget = links?.targets?.parent;
  const parentIdentity = links?.current?.parent;
  const parentAvailable =
    state.agentsOk &&
    links?.stale === false &&
    parentTarget &&
    parentIdentity &&
    agentMatch(state.agents, parentTarget.surfaceRef, parentTarget.expectedSessionId).state === AGENT_MATCH.LIVE;
  if (!parentAvailable) {
    if (!actions.link) {
      actions.link = el("button", "board-session-action");
      actions.link.type = "button";
      actions.link.textContent = "Link orchestrator";
      actions.link.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: "link", pane, button: actions.link },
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
            detail: { key: row.key, role: "manual-open", pane, button: actions.manualOpen },
          }),
        ),
      );
      actions.change = el("button", "board-session-action");
      actions.change.type = "button";
      actions.change.textContent = "Change";
      actions.change.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: "link-change", pane, button: actions.change },
          }),
        ),
      );
      actions.unlink = el("button", "board-session-action");
      actions.unlink.type = "button";
      actions.unlink.textContent = "Unlink";
      actions.unlink.addEventListener("click", () =>
        window.dispatchEvent(
          new CustomEvent(BOARD_ACTION_EVENT, {
            detail: { key: row.key, role: "unlink", pane, button: actions.unlink },
          }),
        ),
      );
    }
    actions.manualLabel.textContent = `Linked by you: ${linked.label}`;
    actions.manualOpen.textContent = `Open linked pane: ${linked.label}`;
    actions.manualOpen.disabled =
      linked.pane.closed || !linked.pane.mounted || linked.pane.ws?.readyState !== WebSocket.OPEN;
    actions.manualLabel.hidden = details.hidden;
    actions.change.hidden = details.hidden;
    actions.unlink.hidden = details.hidden;
    if (!actions.manualLabel.isConnected)
      actions.value.append(actions.manualLabel, actions.manualOpen, actions.change, actions.unlink);
  } else {
    actions.manualLabel?.remove();
    actions.manualOpen?.remove();
    actions.change?.remove();
    actions.unlink?.remove();
  }
}

export function setTicketActionStatus(pane, key, text) {
  const status = pane.rowNodes.get(key)?.actions?.status;
  if (status) status.textContent = text;
  if (pane.selected === key) pane.live.textContent = text;
}
