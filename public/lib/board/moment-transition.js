import { EVENT_TYPE } from "./diff.js";
import { COMPLETED, renderTier } from "./evolution.js";
import { identityOf } from "./identity.js";
import { FIELD, tallyAnchor } from "./layout.js";
import { CONDITIONS } from "./moment-model.js";
import { sampleBody } from "./moment-pose.js";

const geometry = ({ x, y, px }) => ({ x, y, px });
export function makeBody(event, transition, at, prior, placement, active) {
  const currentTicket = transition.current.tickets.find((t) => t.key === event.key);
  const common = {
    ...identityOf(event),
    at,
    condition: currentTicket?.condition ?? CONDITIONS.CONTENT,
    releaseAt: null,
  };
  if (event.type === EVENT_TYPE.DEPARTED) {
    if (!prior) return null;
    const from = geometry(prior);
    const completed = event.terminalStatus === COMPLETED;
    return {
      ...common,
      kind: completed ? "ascend" : "sink",
      from,
      frozenTarget: completed ? { x: from.x, y: FIELD.top, px: 8 } : { ...from, y: from.y + 6 },
      spriteFrom: event.tier,
      spriteTo: event.tier,
    };
  }
  const resumed = sampleBody(active, at, prior);
  const start = resumed ?? prior ?? placement ?? { x: 0, y: 0, px: 0 };
  if (event.type === EVENT_TYPE.EVOLVED || event.type === EVENT_TYPE.DEVOLVED) {
    return {
      ...common,
      kind: event.type === EVENT_TYPE.EVOLVED ? "evolve" : "devolve",
      from: geometry(start),
      spriteFrom: resumed?.spriteTo ?? renderTier({ stage: event.fromStage, status: currentTicket?.status }),
      spriteTo: renderTier({ stage: event.toStage, status: currentTicket?.status }),
    };
  }
  if (event.type === EVENT_TYPE.APPEARED) {
    const destination = placement ?? start;
    return {
      ...common,
      kind: "hatch",
      from: { x: destination.x, y: destination.y, px: 0 },
      spriteFrom: 0,
      spriteTo: placement?.tier ?? resumed?.spriteTo ?? prior?.tier ?? 0,
    };
  }
  return null;
}
export function backlogBody(kind, ticket, at, prior, placement, active) {
  const anchor = tallyAnchor(ticket.stage);
  const resumed = sampleBody(active, at, prior);
  const folding = kind === "fold";
  const from = resumed ?? (folding ? prior : null) ?? anchor;
  const spriteFrom = resumed?.spriteTo ?? (folding ? prior : placement)?.tier ?? 0;
  return {
    ...identityOf(ticket),
    kind,
    at,
    from: geometry(from),
    frozenTarget: folding ? anchor : undefined,
    spriteFrom,
    spriteTo: folding ? spriteFrom : (placement?.tier ?? spriteFrom),
    condition: ticket.condition,
    releaseAt: null,
  };
}
