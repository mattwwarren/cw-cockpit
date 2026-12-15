import { EVENT_TYPE } from "./diff.js";
import { identityOf, keyOf, ticketOrder } from "./identity.js";
import { createInteraction, readInteractions } from "./moment-interaction.js";
import { DURATION, LIVE_STATUS, MOMENT_KIND } from "./moment-model.js";
import { expired, makePose, sampleBody, samplePulse } from "./moment-pose.js";
import { backlogBody, makeBody } from "./moment-transition.js";

export function createMomentBook() {
  const bodies = new Map(),
    pulses = new Map(),
    interactions = new Map();
  function clear() {
    bodies.clear();
    pulses.clear();
    interactions.clear();
  }
  function advance(transition, at) {
    for (const [key, body] of bodies) if (expired(body, at)) bodies.delete(key);
    for (const [key, pulse] of pulses) if (at >= pulse.at + DURATION[MOMENT_KIND.PULSE]) pulses.delete(key);
    for (const [key, interaction] of interactions)
      if (at >= interaction.at + DURATION.interaction) interactions.delete(key);
    const previous = new Map(transition.previousPlacements.map((x) => [x.key, x]));
    const current = new Map(transition.currentPlacements.map((x) => [x.key, x]));
    const claimed = new Set();
    for (const event of transition.events) {
      if (event.type === EVENT_TYPE.CONDITION_CHANGED) {
        pulses.set(event.key, { at, fromCondition: event.fromCondition, toCondition: event.toCondition });
        continue;
      }
      const body = makeBody(
        event,
        transition,
        at,
        previous.get(event.key),
        current.get(event.key),
        bodies.get(event.key),
      );
      if (body) {
        bodies.set(event.key, body);
        claimed.add(event.key);
      } else if (event.type === EVENT_TYPE.DEPARTED) bodies.delete(event.key);
    }
    for (const event of transition.events.filter((x) => x.type === EVENT_TYPE.EVOLVED).sort(ticketOrder)) {
      const origin = previous.get(event.key);
      if (!origin) continue;
      const candidates = [...previous.values()]
        .filter((p) => p.key !== origin.key && p.client === origin.client && p.tier === origin.tier)
        .sort(
          (a, b) =>
            Math.abs(a.x + a.px / 2 - (origin.x + origin.px / 2)) -
              Math.abs(b.x + b.px / 2 - (origin.x + origin.px / 2)) || ticketOrder(a, b),
        );
      if (candidates.length) {
        const interaction = createInteraction(event, candidates[0], origin, candidates[0], at);
        interactions.set(JSON.stringify(interaction.pair), interaction);
        break;
      }
    }
    const beforeBacklog = new Set(transition.previousBacklog.map((x) => x.key));
    const afterBacklog = new Set(transition.currentBacklog.map((x) => x.key));
    for (const row of transition.current.tickets) {
      const key = keyOf(row.ticketId, row.client);
      if (claimed.has(key)) continue;
      const prior = previous.get(key);
      const placement = current.get(key);
      const active = bodies.get(key);
      const repacked =
        prior && placement && (prior.x !== placement.x || prior.y !== placement.y || prior.px !== placement.px);
      if (active?.needsHatchOrigin && placement) {
        active.from = { x: placement.x, y: placement.y, px: 0 };
        active.needsHatchOrigin = false;
      } else if (active?.kind === MOMENT_KIND.HATCH && repacked) {
        const { x, y, px } = sampleBody(active, at, prior);
        active.hatchMove = { x, y, px, at };
      }
      if (!beforeBacklog.has(key) && afterBacklog.has(key))
        bodies.set(key, backlogBody(MOMENT_KIND.FOLD, row, at, prior, active));
      else if (beforeBacklog.has(key) && !afterBacklog.has(key) && row.status === LIVE_STATUS)
        bodies.set(key, backlogBody(MOMENT_KIND.UNFOLD, row, at, prior, active));
      else if (!active && repacked) {
        bodies.set(key, {
          ...identityOf(row),
          kind: MOMENT_KIND.SHIFT,
          at,
          from: { x: prior.x, y: prior.y, px: prior.px },
          spriteFrom: prior.tier,
          spriteTo: placement.tier,
          condition: row.condition,
          releaseAt: null,
        });
      }
    }
    for (const row of transition.current.tickets)
      if (row.status === LIVE_STATUS) {
        const body = bodies.get(keyOf(row.ticketId, row.client));
        if (body?.kind === MOMENT_KIND.EVOLVE && body.releaseAt === null) body.releaseAt = at;
      }
  }
  function read(at, placements, tickets) {
    const placementByKey = new Map(placements.map((x) => [x.key, x]));
    const ticketByKey = new Map(tickets.map((x) => [keyOf(x.ticketId, x.client), x]));
    const keys = new Set([...bodies.keys(), ...pulses.keys(), ...placementByKey.keys()]);
    const poses = [];
    for (const key of keys) {
      const placement = placementByKey.get(key);
      const body = sampleBody(bodies.get(key), at, placement);
      const pulse = samplePulse(pulses.get(key), at);
      const pose = makePose(
        identityOf({
          ticketId: ticketByKey.get(key)?.ticketId ?? JSON.parse(key)[0],
          client: ticketByKey.get(key)?.client ?? JSON.parse(key)[1],
        }),
        body,
        pulse,
        placement,
        ticketByKey.get(key),
      );
      if (pose) poses.push(Object.freeze(pose));
    }
    poses.sort(ticketOrder);
    const frozenPoses = Object.freeze(poses);
    const lookup = new Map(frozenPoses.map((pose) => [pose.key, pose]));
    return {
      poses: Object.freeze({ get: (key) => lookup.get(key), values: () => frozenPoses }),
      interactions: readInteractions(interactions.values(), at),
    };
  }
  return { advance, clear, read };
}
