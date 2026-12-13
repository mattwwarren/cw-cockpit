import { STAGE_ORDER } from "./evolution.js";
import { geometryOrder, keyOf, ticketOrder } from "./identity.js";
import { WAIT_KIND } from "./waiting.js";

export const FIELD = Object.freeze({ left: 40, right: 640, top: 40, bottom: 318 });
export const BAND_TOPS = Object.freeze([288, 255, 216, 168, 111, 40]);
export const BAND_BOTTOMS = Object.freeze([318, 288, 255, 216, 168, 111]);
export const BODY_SIZES = Object.freeze([14, 19, 26, 34, 43, 54]);
const identity = (t) => ({ key: keyOf(t.ticketId, t.client), ticketId: t.ticketId, client: t.client });
const mingle = (index, count, room) => {
  if (count < 2 || room <= 0) return 0;
  if (count - 1 <= room) {
    const step = Math.floor(room / (count - 1));
    return index * step - Math.floor(((count - 1) * step) / 2);
  }
  return (index % (room + 1)) - Math.floor(room / 2);
};

export function layoutFrame(tickets, waitByKey, clients = []) {
  const placements = [],
    overflow = [],
    backlog = [];
  const grouped = Array.from({ length: 6 }, () => []);
  for (const ticket of tickets) {
    const wait = waitByKey.get(keyOf(ticket.ticketId, ticket.client));
    if (wait?.kind === WAIT_KIND.BACKLOG) backlog.push(identity(ticket));
    else grouped[ticket.tier].push(ticket);
  }
  backlog.sort(ticketOrder);
  for (let tier = 0; tier <= 5; tier++) {
    const items = grouped[tier].sort(geometryOrder),
      size = BODY_SIZES[tier];
    const capacity = 600 - size + 1;
    const cell = Math.max(1, Math.floor(600 / Math.max(1, items.length)));
    const spacing = Math.min(cell, Math.max(1, Math.floor((600 - size) / Math.max(1, items.length - 1))));
    const top = BAND_TOPS[tier],
      bottom = BAND_BOTTOMS[tier];
    const room = bottom - top - size;
    for (let i = 0; i < items.length; i++) {
      const ticket = items[i];
      if (i >= capacity) {
        overflow.push(identity(ticket));
        continue;
      }
      const x = 40 + i * spacing;
      const y = top + Math.floor(room / 2) + mingle(i, items.length, room);
      placements.push({ ...identity(ticket), tier, x, y, px: size });
    }
  }
  const orderedClients = [...clients].sort((a, b) =>
    geometryOrder({ client: a.name, ticketId: "" }, { client: b.name, ticketId: "" }),
  );
  const cell = Math.max(1, Math.floor(600 / Math.max(1, orderedClients.length)));
  const rosterStrip = orderedClients.map((c, i) => ({ name: c.name, centerX: 40 + i * cell + Math.floor(cell / 2) }));
  const tallies = STAGE_ORDER.slice(1)
    .map((stage) => {
      const hits = backlog.filter((row) =>
        tickets.some((t) => t.ticketId === row.ticketId && t.client === row.client && t.stage === stage),
      );
      return { stage, count: hits.length, tickets: hits.sort(geometryOrder) };
    })
    .filter((x) => x.count > 0);
  return { placements, overflow, backlog, rosterStrip, tallies };
}

export function bodyAt(frame, x, y) {
  for (let i = frame.placements.length - 1; i >= 0; i--) {
    const p = frame.placements[i];
    if (p.x <= x && x < p.x + p.px && p.y <= y && y < p.y + p.px) return p;
  }
  return null;
}
export function rosterClientAt(frame, x) {
  const cell = Math.max(1, Math.floor(600 / Math.max(1, frame.rosterStrip.length))),
    half = Math.floor(cell / 2);
  return frame.rosterStrip.find((c) => c.centerX - half <= x && x < c.centerX + half)?.name ?? null;
}
export function tallyAt(frame, x, y) {
  if (!(0 <= x && x < 40)) return [];
  const i = BAND_TOPS.findIndex((top, index) => top <= y && y < BAND_BOTTOMS[index]);
  return i <= 0 ? [] : (frame.tallies.find((t) => t.stage === STAGE_ORDER[i])?.tickets ?? []);
}
