// Keyed local ticket-list rendering for the one Squad board pane.
import { el } from "../core/dom.js";
import { conditionOf } from "../lib/board/evolution.js";
import { isAuthoritativeBoard } from "../lib/board/list.js";

const fact = (label, value) => {
  const row = el("div", "board-fact");
  row.append(el("dt", "", label), el("dd", "", value ?? "Unavailable"));
  return row;
};
const staleValue = (value, stale) => (value == null ? "Unavailable" : `${value}${stale ? " · Stale" : ""}`);
const identity = (ticket) => JSON.stringify([ticket.ticketId, ticket.client]);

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

function updateRow(pane, client, ticket) {
  const key = identity(ticket);
  const refs = pane.rowNodes.get(key) ?? rowFor(pane, key);
  refs.ticket = ticket;
  refs.button.dataset.boardKey = key;
  const selected = pane.selected === key;
  refs.button.setAttribute("aria-expanded", String(selected));
  refs.button.setAttribute("aria-controls", `board-detail-${encodeURIComponent(key)}`);
  refs.button.replaceChildren(
    el("span", "board-client", client.name),
    el("span", "board-ticket", `Ticket ${ticket.ticketId}`),
    el("span", "board-stage", staleValue(ticket.stage, ticket._stale)),
    el("span", "board-status", staleValue(ticket.status, ticket._stale)),
    el("span", "board-condition", staleValue(conditionOf(ticket), ticket._stale)),
    el("span", "board-attention", `${client.attention}${client.stale ? " · Stale" : ""}`),
    el("span", "board-wait", `Waiting: ${pane.waiting(key)}`),
    el("span", "board-attempts", `Attempts: ${staleValue(ticket.attempts, ticket._stale)}`),
  );
  refs.details.id = `board-detail-${encodeURIComponent(key)}`;
  refs.details.hidden = !selected;
  if (selected) {
    refs.details.replaceChildren(
      fact("Client", client.name),
      fact("Ticket", ticket.ticketId),
      fact("Status", staleValue(ticket.status, ticket._stale)),
      fact("Stage", staleValue(ticket.stage, ticket._stale)),
      fact("Attention", `${client.attention}${client.stale ? " · Stale" : ""}`),
      fact("Attempts", staleValue(ticket.attempts, ticket._stale)),
      fact("Condition", staleValue(conditionOf(ticket), ticket._stale)),
      fact("Waiting", pane.waiting(key)),
      fact("Age", staleValue(ticket.ageMin == null ? null : `${ticket.ageMin} min`, ticket._stale)),
      fact("Recommendation", staleValue(ticket.recommend, ticket._stale)),
      fact("Lane", staleValue(ticket.lane, ticket._stale)),
      fact("Reason", staleValue(ticket.reason || null, ticket._stale)),
      fact("PR state", staleValue(ticket.prState, ticket._stale)),
      fact(
        "Orchestrator",
        pane.role(ticket._roles?.parent, ticket.links?.current?.parent, ticket.links?.historical?.parent),
      ),
      fact("Worker", pane.role(ticket._roles?.worker, ticket.links?.current?.worker, ticket.links?.historical?.worker)),
      fact(
        "Client gate",
        `${client.attention}${pane.snapshot?.sources?.status?.ok && pane.snapshot.sources.status.stale === false ? "" : " · Stale"}`,
      ),
      fact("Lane cap", client.laneCap ? "Yes" : "No"),
      fact("Client tag", client.tag),
      fact("Client details", Array.isArray(client.detail) ? client.detail.join("; ") || null : null),
    );
  }
  return key;
}

export function renderBoardList(pane) {
  if (pane.closed) return;
  const snapshot = pane.getSnapshot();
  pane.snapshot = snapshot;
  const clients = Array.isArray(snapshot?.clients) ? snapshot.clients : [];
  const outcome = pane.getOutcome();
  const previousOrder = pane.visibleOrder ?? [];
  const bodyTop = pane.body.getBoundingClientRect().top;
  const focusedKey = [...pane.rowNodes].find(([, row]) => row.item.contains(document.activeElement))?.[0] ?? null;
  const previousScroll = [...pane.rows.children].find((item) => item.getBoundingClientRect().bottom > bodyTop) ?? null;
  const scrollAnchor = previousScroll?.querySelector(".board-row")?.dataset.boardKey ?? null;
  const scrollOffset = previousScroll ? previousScroll.getBoundingClientRect().top : 0;
  pane.banner.textContent = pane.statusText(snapshot, outcome);
  pane.banner.hidden = !pane.banner.textContent;
  pane.sourceStatus.textContent = pane.sourceText(snapshot);
  pane.sourceStatus.hidden = !pane.sourceStatus.textContent;
  const nextKeys = new Set();
  const nextOrder = [];
  const orderedItems = [];
  for (const client of clients) {
    for (const ticket of Array.isArray(client.tickets) ? client.tickets : []) {
      const key = updateRow(pane, client, ticket);
      nextKeys.add(key);
      nextOrder.push(key);
      orderedItems.push(pane.rowNodes.get(key).item);
    }
    if (
      !client.tickets.length &&
      (client.attention !== "fine" || client.laneCap || client.tag || client.detail?.length)
    ) {
      const key = `gate:${client.name}`;
      nextKeys.add(key);
      let row = pane.rowNodes.get(key);
      if (!row) {
        row = rowFor(pane, key);
      }
      row.button.setAttribute("aria-expanded", String(pane.selected === key));
      row.button.setAttribute("aria-controls", `board-detail-${encodeURIComponent(key)}`);
      row.button.replaceChildren(
        el("span", "board-client", client.name),
        el("span", "board-ticket", "Client gate"),
        el("span", "board-stage", `${client.attention}${client.stale ? " · Stale" : ""}`),
        el("span", "board-attention", client.laneCap ? "Lane cap" : "Status"),
      );
      row.details.id = `board-detail-${encodeURIComponent(key)}`;
      row.details.hidden = pane.selected !== key;
      if (pane.selected === key)
        row.details.replaceChildren(
          fact("Client gate", `${client.attention}${client.stale ? " · Stale" : ""}`),
          fact("Lane cap", client.laneCap ? "Yes" : "No"),
          fact("Client tag", client.tag),
          fact("Client details", client.detail?.join("; ") || null),
        );
      nextOrder.push(key);
      row.item.classList.add("board-gate");
      orderedItems.push(row.item);
    }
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
  }
  pane.visibleOrder = nextOrder;
  if (scrollAnchor && nextKeys.has(scrollAnchor)) {
    const anchor = pane.rowNodes.get(scrollAnchor)?.item;
    if (anchor) pane.body.scrollTop += anchor.getBoundingClientRect().top - scrollOffset;
  }
}
