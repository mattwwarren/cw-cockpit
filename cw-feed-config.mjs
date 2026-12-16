/** Parse the independent ticket-rule clock used by the A2 board. */
export function cwFeedConfig(env = process.env) {
  const parsed = Number(env.COCKPIT_CW_TICK_S ?? 30);
  return { tickSeconds: Number.isFinite(parsed) && parsed > 0 ? parsed : 30 };
}
