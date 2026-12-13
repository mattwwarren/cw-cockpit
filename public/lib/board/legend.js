import { EVENT_TYPE } from "./diff.js";
import { COMPLETED } from "./evolution.js";
import { identityOf, ticketOrder } from "./identity.js";

export function createLegendRoll(ttl = 90) {
  const entries = new Map();
  function commit(events, previousPlacements, now) {
    const xByKey = new Map(previousPlacements.map((p) => [p.key, p.x]));
    for (const event of events) {
      if (event.type !== EVENT_TYPE.DEPARTED || event.terminalStatus !== COMPLETED) continue;
      const identity = identityOf(event);
      const { key } = identity;
      if (!entries.has(key))
        entries.set(key, {
          ...identity,
          tier: event.tier,
          at: now,
          x: xByKey.get(key) ?? 340,
        });
    }
    for (const [key, entry] of entries) if (now - entry.at > ttl) entries.delete(key);
  }
  function read(now) {
    return [...entries.values()]
      .filter((e) => now - e.at <= ttl)
      .map((e) => ({ ...e, ageFraction: Math.max(0, Math.min(1, (now - e.at) / ttl)) }))
      .sort(ticketOrder);
  }
  return { commit, read };
}
