import { EVENT_TYPE } from "./diff.js";
import { COMPLETED, renderTier } from "./evolution.js";
import { identityOf } from "./identity.js";
import { FIELD, tallyAnchor } from "./layout.js";

const byKey = (rows) => new Map(rows.map((x) => [x.key, x]));
export function startGeometry(key, previous, current, active, at, sampleBody) {
  const pose = active && sampleBody(active, at, active.target ?? previous.get(key) ?? active.from);
  if (pose) return { x: pose.x, y: pose.y, px: pose.px, tier: pose.spriteTo };
  const p = previous.get(key) ?? current.get(key);
  return p ? { x: p.x, y: p.y, px: p.px, tier: p.tier } : { x: 0, y: 0, px: 0, tier: 0 };
}
export function makeBody(event, transition, at, active, sampleBody) {
  const previous = byKey(transition.previousPlacements),
    current = byKey(transition.currentPlacements);
  const identity = identityOf(event),
    currentTicket = transition.current.tickets.find((t) => t.key === event.key);
  const start = startGeometry(event.key, previous, current, active, at, sampleBody);
  const destination = current.get(event.key) ?? start;
  const common = {
    ...identity,
    at,
    from: { x: start.x, y: start.y, px: start.px },
    target: destination,
    spriteFrom: start.tier,
    spriteTo: destination.tier,
    condition: currentTicket?.condition ?? "content",
    releaseAt: null,
  };
  if (event.type === EVENT_TYPE.EVOLVED || event.type === EVENT_TYPE.DEVOLVED) {
    const kind = event.type === EVENT_TYPE.EVOLVED ? "evolve" : "devolve";
    return {
      ...common,
      kind,
      spriteFrom: renderTier({ stage: event.fromStage, status: currentTicket?.status }),
      spriteTo: renderTier({ stage: event.toStage, status: currentTicket?.status }),
      endAt: at + (kind === "evolve" ? 2 : 1.4),
    };
  }
  if (event.type === EVENT_TYPE.APPEARED) {
    return {
      ...common,
      kind: "hatch",
      endAt: at + 1.2,
      from: { x: destination.x, y: destination.y, px: 0 },
      spriteFrom: 0,
      spriteTo: destination.tier,
    };
  }
  if (event.type === EVENT_TYPE.DEPARTED && previous.has(event.key)) {
    common.from = { x: previous.get(event.key).x, y: previous.get(event.key).y, px: previous.get(event.key).px };
    common.target =
      event.terminalStatus === COMPLETED
        ? { x: common.from.x, y: FIELD.top, px: 8 }
        : { x: common.from.x, y: common.from.y + 6, px: common.from.px };
    const kind = event.terminalStatus === COMPLETED ? "ascend" : "sink";
    return {
      ...common,
      kind,
      endAt: at + (kind === "ascend" ? 2 : 1),
      spriteFrom: event.tier,
      spriteTo: event.tier,
    };
  }
  return null;
}
export function backlogBody(identity, kind, ticket, at, placement, active, sampleBody) {
  const anchor = tallyAnchor(ticket.stage);
  if (kind === "fold")
    return {
      ...identity,
      kind,
      at,
      endAt: at + 0.6,
      from: placement ? { x: placement.x, y: placement.y, px: placement.px } : anchor,
      target: anchor,
      spriteFrom: placement?.tier ?? 0,
      spriteTo: placement?.tier ?? 0,
      condition: ticket.condition,
      releaseAt: null,
    };
  let from = anchor;
  let spriteFrom = placement?.tier ?? 0;
  const pose = active && sampleBody(active, at, active.target);
  if (pose) {
    from = { x: pose.x, y: pose.y, px: pose.px };
    spriteFrom = pose.spriteTo;
  }
  return {
    ...identity,
    kind: "unfold",
    at,
    endAt: at + 0.8,
    from,
    target: placement ?? from,
    spriteFrom,
    spriteTo: placement?.tier ?? spriteFrom,
    condition: ticket.condition,
    releaseAt: null,
  };
}
