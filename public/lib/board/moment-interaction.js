import { compareTuple } from "./identity.js";
import { DURATION } from "./moment-model.js";

const pairOrder = (a, b) => compareTuple(a.pair[0], b.pair[0]) || compareTuple(a.pair[1], b.pair[1]);
export function canonicalPair(a, b) {
  const aa = [a.ticketId, a.client],
    bb = [b.ticketId, b.client];
  return compareTuple(aa, bb) <= 0 ? [aa, bb] : [bb, aa];
}
export function createInteraction(a, b, pa, pb, at) {
  const pair = canonicalPair(a, b);
  return {
    pair,
    x: (pa.x + pa.px / 2 + pb.x + pb.px / 2) / 2,
    y: (pa.y + pa.px / 2 + pb.y + pb.px / 2) / 2,
    at,
    progress: 0,
  };
}
export function readInteractions(items, at) {
  return [...items]
    .filter((x) => at < x.at + DURATION.interaction)
    .map(({ pair, x, y, at: start }) => ({
      pair: pair.map((tuple) => [...tuple]),
      x,
      y,
      progress: Math.max(0, Math.min(1, (at - start) / DURATION.interaction)),
    }))
    .sort(pairOrder);
}
