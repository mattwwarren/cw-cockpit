import { rawTier, renderTier } from "./evolution.js";
import { keyOf, ticketOrder } from "./identity.js";

export const EVENT_TYPE = Object.freeze({
  APPEARED: "appeared",
  DEPARTED: "departed",
  EVOLVED: "evolved",
  DEVOLVED: "devolved",
  CONDITION_CHANGED: "conditionChanged",
});

const identity = (t) => ({ key: keyOf(t.ticketId, t.client), ticketId: t.ticketId, client: t.client });
const order = (a, b) => ticketOrder(a, b);

export function diffSnapshots(previous, current) {
  const before = new Map(previous.tickets.map((t) => [keyOf(t.ticketId, t.client), t]));
  const after = new Map(current.tickets.map((t) => [keyOf(t.ticketId, t.client), t]));
  const events = [];
  for (const t of [...current.tickets].filter((x) => !before.has(keyOf(x.ticketId, x.client))).sort(order))
    events.push({ type: EVENT_TYPE.APPEARED, ...identity(t) });
  const evidence = new Map(current.terminalEvidence.map((e) => [keyOf(e.ticketId, e.client), e]));
  for (const t of [...previous.tickets].filter((x) => !after.has(keyOf(x.ticketId, x.client))).sort(order)) {
    const best = t.stageHighWater ?? t.stage;
    const tier = renderTier({ stage: best, status: t.status });
    const term = evidence.get(keyOf(t.ticketId, t.client));
    events.push({
      type: EVENT_TYPE.DEPARTED,
      ...identity(t),
      tier,
      terminalStatus: term?.status ?? null,
      disposition: term?.disposition ?? null,
    });
  }
  for (const t of [...previous.tickets].filter((x) => after.has(keyOf(x.ticketId, x.client))).sort(order)) {
    const next = after.get(keyOf(t.ticketId, t.client));
    if (t.stage !== next.stage && rawTier(next.stage) > rawTier(t.stage))
      events.push({ type: EVENT_TYPE.EVOLVED, ...identity(t), fromStage: t.stage, toStage: next.stage });
    else if (t.stage !== next.stage && rawTier(next.stage) < rawTier(t.stage))
      events.push({ type: EVENT_TYPE.DEVOLVED, ...identity(t), fromStage: t.stage, toStage: next.stage });
    if (t.condition !== next.condition)
      events.push({
        type: EVENT_TYPE.CONDITION_CHANGED,
        ...identity(t),
        fromCondition: t.condition,
        toCondition: next.condition,
      });
  }
  return events;
}
