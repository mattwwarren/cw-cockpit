// Keyed local ticket-list rendering for the one Squad board pane.
import { el } from "../core/dom.js";
import { conditionOf } from "../lib/board/evolution.js";
import { isAuthoritativeBoard } from "../lib/board/list.js";
import { ATTENTION, ticketAttention } from "../lib/kinds.js";

const fact = (label, value) => {
  const row = el("div", "board-fact");
  row.append(el("dt", "", label), el("dd", "", value ?? "Unavailable"));
  return row;
};
const staleValue = (value, stale) => (value == null ? "Unavailable" : `${value}${stale ? " · Stale" : ""}`);
const gateFacts = (gate) => [
  fact("Client gate", staleValue(gate?.attention, gate?.stale)),
  fact("Lane cap", staleValue(gate ? (gate.laneCap ? "Yes" : "No") : null, gate?.stale)),
  fact("Client tag", staleValue(gate?.tag, gate?.stale)),
  fact("Client details", staleValue(gate?.detail?.join("; ") || null, gate?.stale)),
];
const defaultGate = { attention: ATTENTION.FINE, laneCap: false, tag: null, detail: [], stale: false };

function rowFor(pane, key) {
  const item = el("li", "board-item");
  const button = el("button", "board-row");
  button.type = "button";
  const details = el("dl", "board-details");
  const refs = { item, button, details };
  button.addEventListener("click", () => {
    pane.selected = pane.selected === key ? null : key;
    pane.setSelection(pane.selected);
    renderBoardList(pane);
    refs.button.focus();
  });
  item.append(button, details);
  pane.rowNodes.set(key, refs);
  return refs;
}

function updateRow(pane, { key, ticket, roles, stale }, gate) {
  const refs = pane.rowNodes.get(key) ?? rowFor(pane, key);
  refs.ticket = ticket;
  refs.button.dataset.boardKey = key;
  const selected = pane.selected === key;
  const attention = staleValue(ticketAttention(ticket), stale);
  const waiting = pane.waiting(key);
  refs.button.setAttribute("aria-expanded", String(selected));
  refs.button.setAttribute("aria-controls", `board-detail-${encodeURIComponent(key)}`);
  refs.button.replaceChildren(
    el("span", "board-client", ticket.client),
    el("span", "board-ticket", `Ticket ${ticket.ticketId}`),
    el("span", "board-stage", staleValue(ticket.stage, stale)),
    el("span", "board-status", staleValue(ticket.status, stale)),
    el("span", "board-condition", staleValue(conditionOf(ticket), stale)),
    el("span", "board-attention", attention),
    el("span", "board-wait", `Waiting: ${waiting}`),
    el("span", "board-attempts", `Attempts: ${staleValue(ticket.attempts, stale)}`),
  );
  refs.details.id = `board-detail-${encodeURIComponent(key)}`;
  refs.details.hidden = !selected;
  if (selected) {
    refs.details.replaceChildren(
      fact("Client", ticket.client),
      fact("Ticket", ticket.ticketId),
      fact("Status", staleValue(ticket.status, stale)),
      fact("Stage", staleValue(ticket.stage, stale)),
      fact("Attention", attention),
      fact("Attempts", staleValue(ticket.attempts, stale)),
      fact("Condition", staleValue(conditionOf(ticket), stale)),
      fact("Waiting", waiting),
      fact("Age", staleValue(ticket.ageMin == null ? null : `${ticket.ageMin} min`, stale)),
      fact("Recommendation", staleValue(ticket.recommend, stale)),
      fact("Lane", staleValue(ticket.lane, stale)),
      fact("Reason", staleValue(ticket.reason || null, stale)),
      fact("PR state", staleValue(ticket.prState, stale)),
      fact("Orchestrator", pane.role(roles.parent)),
      fact("Worker", pane.role(roles.worker)),
      ...gateFacts(gate),
    );
  }
  return refs.item;
}

export function renderBoardList(pane) {
  if (pane.closed) return;
  const snapshot = pane.getSnapshot();
  const rows = snapshot?._rows ?? [];
  const gates = new Map((snapshot?._gates ?? []).map((gate) => [gate.name, gate]));
  const clientsWithTickets = new Set(rows.map(({ ticket }) => ticket.client));
  const outcome = pane.getOutcome();
  const previousOrder = pane.visibleOrder ?? [];
  const focused = document.activeElement;
  const focusedKey = [...pane.rowNodes].find(([, row]) => row.item.contains(focused))?.[0];
  const bodyTop = pane.body.getBoundingClientRect().top;
  const previousScroll =
    pane.body.scrollTop > 0
      ? [...pane.rows.children].find((item) => item.getBoundingClientRect().bottom > bodyTop)
      : null;
  const scrollAnchor = previousScroll?.querySelector(".board-row")?.dataset.boardKey ?? null;
  const scrollOffset = previousScroll ? previousScroll.getBoundingClientRect().top : 0;
  pane.banner.textContent = pane.statusText(snapshot, outcome);
  pane.banner.hidden = !pane.banner.textContent;
  pane.sourceStatus.textContent = pane.sourceText(snapshot);
  pane.sourceStatus.hidden = !pane.sourceStatus.textContent;
  const nextKeys = new Set();
  const nextOrder = [];
  const orderedItems = [];
  for (const entry of rows) {
    const gate = gates.get(entry.ticket.client) ?? (snapshot._gateDefaultsAvailable ? defaultGate : null);
    orderedItems.push(updateRow(pane, entry, gate));
    nextKeys.add(entry.key);
    nextOrder.push(entry.key);
  }
  for (const [name, gate] of gates) {
    if (clientsWithTickets.has(name)) continue;
    const key = `gate:${name}`;
    const row = pane.rowNodes.get(key) ?? rowFor(pane, key);
    const selected = pane.selected === key;
    row.button.dataset.boardKey = key;
    row.button.setAttribute("aria-expanded", String(selected));
    row.button.setAttribute("aria-controls", `board-detail-${encodeURIComponent(key)}`);
    row.button.replaceChildren(
      el("span", "board-client", name),
      el("span", "board-ticket", "Client gate"),
      el("span", "board-stage", staleValue(gate.attention, gate.stale)),
      el("span", "board-attention", gate.laneCap ? staleValue("Lane cap", gate.stale) : "Status"),
    );
    row.details.id = `board-detail-${encodeURIComponent(key)}`;
    row.details.hidden = !selected;
    if (selected) row.details.replaceChildren(...gateFacts(gate));
    row.item.classList.add("board-gate");
    orderedItems.push(row.item);
    nextKeys.add(key);
    nextOrder.push(key);
  }
  const removed = [];
  for (const [key, row] of pane.rowNodes) {
    if (nextKeys.has(key)) continue;
    removed.push({ key, row });
    row.item.remove();
    pane.rowNodes.delete(key);
  }
  let cursor = pane.rows.firstElementChild;
  for (const item of orderedItems) {
    if (item !== cursor) pane.rows.insertBefore(item, cursor);
    cursor = item.nextElementSibling;
  }
  const authoritative = isAuthoritativeBoard(snapshot, outcome);
  const selectedLoss = authoritative ? removed.find(({ key }) => pane.selected === key) : null;
  if (selectedLoss) {
    const ticket = selectedLoss.row.ticket;
    pane.live.textContent = ticket ? `Ticket ${ticket.ticketId} for ${ticket.client} is no longer on the board.` : "";
    pane.selected = null;
    pane.setSelection(null);
  }
  const focusedLoss = removed.find(({ key }) => key === focusedKey);
  if (focusedLoss) {
    const oldIndex = previousOrder.indexOf(focusedLoss.key);
    const successor = previousOrder.slice(oldIndex + 1).find((key) => nextKeys.has(key));
    const target = successor ? pane.rowNodes.get(successor)?.button : null;
    (target ?? pane.heading).focus();
  } else if (focusedKey && document.activeElement !== focused) {
    pane.rowNodes.get(focusedKey)?.button.focus({ preventScroll: true });
  }
  pane.visibleOrder = nextOrder;
  if (scrollAnchor && nextKeys.has(scrollAnchor)) {
    const anchor = pane.rowNodes.get(scrollAnchor)?.item;
    if (anchor) pane.body.scrollTop += anchor.getBoundingClientRect().top - scrollOffset;
  }
}
