import { rawTier } from "./evolution.js";
import { keyOf, ticketOrder } from "./identity.js";

const identity = (t) => ({ key: keyOf(t.ticketId, t.client), ticketId: t.ticketId, client: t.client });
const order = (a, b) => ticketOrder(a, b);

export function diffSnapshots(previous, current) {
  const before = new Map(previous.tickets.map((t) => [keyOf(t.ticketId, t.client), t]));
  const after = new Map(current.tickets.map((t) => [keyOf(t.ticketId, t.client), t]));
  const events = [];
  for (const t of [...current.tickets].filter((x) => !before.has(keyOf(x.ticketId, x.client))).sort(order))
    events.push({ type: "appeared", ...identity(t) });
  const evidence = new Map(current.terminalEvidence.map((e) => [keyOf(e.ticketId, e.client), e]));
  for (const t of [...previous.tickets].filter((x) => !after.has(keyOf(x.ticketId, x.client))).sort(order)) {
    const best = t.stageHighWater ?? t.stage;
    const tier = t.status === "pending" && [null, "harden", "plan"].includes(best) ? 0 : rawTier(best);
    const term = evidence.get(keyOf(t.ticketId, t.client));
    events.push({
      type: "departed",
      ...identity(t),
      tier,
      terminalStatus: term?.status ?? null,
      disposition: term?.disposition ?? null,
    });
  }
  for (const t of [...previous.tickets].filter((x) => after.has(keyOf(x.ticketId, x.client))).sort(order)) {
    const next = after.get(keyOf(t.ticketId, t.client));
    if (t.stage !== next.stage && rawTier(next.stage) > rawTier(t.stage))
      events.push({ type: "evolved", ...identity(t), fromStage: t.stage, toStage: next.stage });
    else if (t.stage !== next.stage && rawTier(next.stage) < rawTier(t.stage))
      events.push({ type: "devolved", ...identity(t), fromStage: t.stage, toStage: next.stage });
    if (t.condition !== next.condition)
      events.push({
        type: "conditionChanged",
        ...identity(t),
        fromCondition: t.condition,
        toCondition: next.condition,
      });
  }
  return events;
}
