// Keyed local ticket-list rendering for the one Squad board pane.
import { el } from "../core/dom.js";
import { conditionOf } from "../lib/board/evolution.js";
import { BOARD_SELECT_EVENT } from "../lib/events.js";
import { ATTENTION, ticketAttention } from "../lib/kinds.js";
import { updateTicketActions } from "./board-ticket-actions.js";

const gateLabels = ["Client gate", "Lane cap", "Client tag", "Client details"];
const ticketLabels = [
  "Client",
  "Ticket",
  "Status",
  "Stage",
  "Furthest stage",
  "Attention",
  "Attempts",
  "Condition",
  "Waiting",
  "Age",
  "Recommendation",
  "Lane",
  "Reason",
  "PR state",
  "Orchestrator",
  "Worker",
  ...gateLabels,
];
const ticketFields = ["client", "ticket", "stage", "status", "condition", "attention", "wait", "attempts"];
const gateFields = ["client", "ticket", "stage", "attention"];

const fact = (label, details) => {
  const row = el("div", "board-fact");
  const value = el("dd");
  row.append(el("dt", "", label), value);
  details.append(row);
  return value;
};
const setText = (node, text) => {
  if (node.textContent !== text) node.textContent = text;
};
const updateValues = (nodes, values) => {
  for (const [index, node] of nodes.entries()) setText(node, values[index]);
};
const staleValue = (value, stale) => (value == null ? "Unavailable" : `${value}${stale ? " · Stale" : ""}`);
const gateValues = (gate) => [
  staleValue(gate?.attention, gate?.stale),
  staleValue(gate ? (gate.laneCap ? "Yes" : "No") : null, gate?.stale),
  staleValue(gate?.tag, gate?.stale),
  staleValue(gate?.detail?.join("; ") || null, gate?.stale),
];
const defaultGate = { attention: ATTENTION.FINE, laneCap: false, tag: null, detail: [], stale: false };

function rowFor(pane, key, gateOnly = false) {
  const item = el("li", "board-item");
  if (gateOnly) item.classList.add("board-gate");
  const button = el("button", "board-row");
  button.type = "button";
  button.dataset.boardKey = key;
  const details = el("div", "board-details");
  details.id = `board-detail-${encodeURIComponent(key)}`;
  button.setAttribute("aria-controls", details.id);
  const factsList = el("dl", "board-facts");
  const fields = (gateOnly ? gateFields : ticketFields).map((field) => el("span", `board-${field}`));
  const facts = (gateOnly ? gateLabels : ticketLabels).map((label) => fact(label, factsList));
  details.append(factsList);
  const refs = { key, item, button, details, fields, facts };
  button.addEventListener("click", () => {
    window.dispatchEvent(new CustomEvent(BOARD_SELECT_EVENT, { detail: { key, pane } }));
  });
  button.append(...fields);
  item.append(button, details);
  pane.rowNodes.set(key, refs);
  return refs;
}

function setExpanded(row, selected) {
  if (row.button.getAttribute("aria-expanded") !== String(selected)) {
    row.button.setAttribute("aria-expanded", String(selected));
    row.details.hidden = !selected;
  }
}

function updateRow(pane, { key, ticket, generation, roles, stale }, gate) {
  const refs = pane.rowNodes.get(key) ?? rowFor(pane, key);
  refs.ticket = ticket;
  refs.generation = generation;
  const selected = pane.selected === key;
  const stage = staleValue(ticket.stage, stale);
  const status = staleValue(ticket.status, stale);
  const condition = staleValue(conditionOf(ticket), stale);
  const attention = staleValue(ticketAttention(ticket), stale);
  const attempts = staleValue(ticket.attempts, stale);
  const waiting = pane.waiting(key);
  setExpanded(refs, selected);
  updateValues(refs.fields, [
    ticket.client,
    `Ticket ${ticket.ticketId}`,
    stage,
    status,
    condition,
    attention,
    `Waiting: ${waiting}`,
    `Attempts: ${attempts}`,
  ]);
  if (selected) {
    updateValues(refs.facts, [
      ticket.client,
      ticket.ticketId,
      status,
      stage,
      staleValue(ticket.stageHighWater, stale),
      attention,
      attempts,
      condition,
      waiting,
      staleValue(ticket.ageMin == null ? null : `${ticket.ageMin} min`, stale),
      staleValue(ticket.recommend, stale),
      staleValue(ticket.lane, stale),
      staleValue(ticket.reason || null, stale),
      staleValue(ticket.prState, stale),
      pane.role(roles.parent),
      pane.role(roles.worker),
      ...gateValues(gate),
    ]);
  }
  updateTicketActions(pane, refs);
  if (refs.actions?.status) setText(refs.actions.status, pane.actionStatus.get(key) ?? "");
  return refs.item;
}

const visibleHeight = (bounds, viewport) =>
  Math.max(0, Math.min(bounds.bottom, viewport.bottom) - Math.max(bounds.top, viewport.top));

function findScrollAnchor(pane, previousOrder, nextKeys, viewport) {
  if (pane.body.scrollTop <= 0) return null;
  for (const key of previousOrder) {
    if (!nextKeys.has(key)) continue;
    const item = pane.rowNodes.get(key).item;
    const bounds = item.getBoundingClientRect();
    if (visibleHeight(bounds, viewport) > 0) return { item, offset: bounds.top - viewport.top };
  }
  return null;
}

function rowViewport(pane) {
  const { top, bottom } = pane.body.getBoundingClientRect();
  const banner = pane.banner.hidden ? null : pane.banner.getBoundingClientRect();
  return { top: banner && banner.top <= top + 1 ? banner.bottom : top, bottom };
}

function showFocusedRow(pane, button, previousHeight) {
  const { body } = pane;
  const viewport = rowViewport(pane);
  const bounds = button.getBoundingClientRect();
  if (visibleHeight(bounds, viewport) >= previousHeight) return;
  if (bounds.top < viewport.top) body.scrollTop += bounds.top - viewport.top;
  else if (bounds.bottom > viewport.bottom) {
    body.scrollTop += Math.min(bounds.bottom - viewport.bottom, bounds.top - viewport.top);
  }
}

export function renderBoardList(pane, renderInspection) {
  if (pane.closed) return;
  const snapshot = pane.getSnapshot();
  const rows = snapshot?._rows ?? [];
  const gates = new Map((snapshot?._gates ?? []).map((gate) => [gate.name, gate]));
  const clientsWithTickets = new Set(rows.map(({ ticket }) => ticket.client));
  const gateOnly = [...gates].filter(([name]) => !clientsWithTickets.has(name));
  const nextOrder = [...rows.map(({ key }) => key), ...gateOnly.map(([name]) => `gate:${name}`)];
  const nextKeys = new Set(nextOrder);
  const outcome = pane.getOutcome();
  const previousOrder = pane.visibleOrder ?? [];
  const focused = document.activeElement;
  const focusedKey = [...pane.rowNodes].find(([, row]) => row.item.contains(focused))?.[0];
  const viewport = pane.body.getBoundingClientRect();
  const focusHeight = focusedKey ? visibleHeight(focused.getBoundingClientRect(), rowViewport(pane)) : 0;
  const anchor = findScrollAnchor(pane, previousOrder, nextKeys, viewport);
  renderInspection();
  setText(pane.banner, pane.statusText(snapshot, outcome));
  pane.banner.hidden = !pane.banner.textContent;
  const clearance = `${pane.banner.offsetHeight}px`;
  if (pane.body.style.getPropertyValue("--board-banner-clearance") !== clearance)
    pane.body.style.setProperty("--board-banner-clearance", clearance);
  setText(pane.sourceStatus, pane.sourceText(snapshot));
  pane.sourceStatus.hidden = !pane.sourceStatus.textContent;
  const orderedItems = [];
  for (const entry of rows) {
    const gate = gates.get(entry.ticket.client) ?? (snapshot._gateDefaultsAvailable ? defaultGate : null);
    orderedItems.push(updateRow(pane, entry, gate));
  }
  for (const [name, gate] of gateOnly) {
    const key = `gate:${name}`;
    const row = pane.rowNodes.get(key) ?? rowFor(pane, key, true);
    const selected = pane.selected === key;
    setExpanded(row, selected);
    updateValues(row.fields, [
      name,
      "Client gate",
      staleValue(gate.attention, gate.stale),
      gate.laneCap ? staleValue("Lane cap", gate.stale) : "Status",
    ]);
    if (selected) updateValues(row.facts, gateValues(gate));
    orderedItems.push(row.item);
  }
  for (const [key, row] of pane.rowNodes) {
    if (nextKeys.has(key)) continue;
    pane.actionStatus.delete(key);
    row.item.remove();
    pane.rowNodes.delete(key);
  }
  let cursor = pane.rows.firstElementChild;
  for (const item of orderedItems) {
    if (item !== cursor) pane.rows.insertBefore(item, cursor);
    cursor = item.nextElementSibling;
  }
  pane.visibleOrder = nextOrder;
  if (anchor) {
    pane.body.scrollTop += anchor.item.getBoundingClientRect().top - viewport.top - anchor.offset;
  }
  if (focusedKey) {
    const survives = nextKeys.has(focusedKey);
    const focusKey = survives
      ? focusedKey
      : previousOrder.slice(previousOrder.indexOf(focusedKey) + 1).find((key) => nextKeys.has(key));
    const button = pane.rowNodes.get(focusKey)?.button;
    if (!survives || document.activeElement !== focused) (button ?? pane.heading).focus({ preventScroll: true });
    if (focusHeight > 0 && button) showFocusedRow(pane, button, survives ? focusHeight : Infinity);
  }
}
