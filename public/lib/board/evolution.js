export const STAGE_ORDER = [null, "harden", "plan", "impl", "review", "finalize"];
export const DOZE_MIN = 5;
export const SLEEP_MIN = 15;
export const rawTier = (stage) => Math.max(0, STAGE_ORDER.indexOf(stage));
export const isEgg = (ticket) => ticket.status === "pending" && [null, "harden", "plan"].includes(ticket.stage);

export function conditionOf(ticket) {
  if (ticket.recommend === "STOP") return "critical";
  if (ticket.recommend === "PEEK" || ["blocked_on_user", "awaiting_operator_signoff"].includes(ticket.status))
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
    key: ticket.key ?? JSON.stringify([ticket.ticketId, ticket.client]),
    condition: conditionOf(ticket),
    tier: isEgg(ticket) ? 0 : current,
    ghostTier: ticket.stageHighWater !== null && ticket.stageHighWater !== undefined && high > current ? high : null,
    wear: ticket.attempts,
  };
}
