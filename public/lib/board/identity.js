/** Collision-safe identity for board rules and events. */
export const keyOf = (ticketId, client) => JSON.stringify([ticketId, client]);
export const identityOf = ({ ticketId, client }) => ({ key: keyOf(ticketId, client), ticketId, client });

/** Compare strings by Unicode code point rather than UTF-16 code unit. */
export function compareCodePoints(a, b) {
  const aa = Array.from(a, (c) => c.codePointAt(0));
  const bb = Array.from(b, (c) => c.codePointAt(0));
  for (let i = 0; i < Math.min(aa.length, bb.length); i++) if (aa[i] !== bb[i]) return aa[i] - bb[i];
  return aa.length - bb.length;
}

export function compareTuple(a, b) {
  return compareCodePoints(a[0], b[0]) || compareCodePoints(a[1], b[1]);
}

export const ticketOrder = (a, b) => compareTuple([a.ticketId, a.client], [b.ticketId, b.client]);
export const geometryOrder = (a, b) =>
  compareCodePoints(a.client, b.client) || compareCodePoints(a.ticketId, b.ticketId);
