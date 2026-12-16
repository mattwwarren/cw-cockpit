import { RECOMMEND, STAGES } from "../kinds.js";
import { identityOf } from "./identity.js";

export { COMPLETED } from "../kinds.js";

export const PENDING = "pending";
export const STAGE_ORDER = Object.freeze([null, ...STAGES]);
const EGG_STAGES = STAGE_ORDER.slice(0, 3);
export const DOZE_MIN = 5;
export const SLEEP_MIN = 15;
export const rawTier = (stage) => Math.max(0, STAGE_ORDER.indexOf(stage));
export const isEgg = (ticket) => ticket.status === PENDING && EGG_STAGES.includes(ticket.stage);
export const renderTier = (ticket) => (isEgg(ticket) ? 0 : rawTier(ticket.stage));

export function conditionOf(ticket) {
  if (ticket.recommend === RECOMMEND.STOP) return "critical";
  if (ticket.recommend === RECOMMEND.PEEK || ["blocked_on_user", "awaiting_operator_signoff"].includes(ticket.status))
    return "agitated";
  if (ticket.idleMin >= SLEEP_MIN) return "sleeping";
  if (ticket.idleMin >= DOZE_MIN) return "dozing";
  return "content";
}

export function evolveTicket(ticket) {
  const current = rawTier(ticket.stage);
  const high = rawTier(ticket.stageHighWater);
  return {
    ...ticket,
    ...identityOf(ticket),
    condition: conditionOf(ticket),
    tier: renderTier(ticket),
    ghostTier: ticket.stageHighWater !== null && ticket.stageHighWater !== undefined && high > current ? high : null,
    wear: ticket.attempts ?? 0,
  };
}
