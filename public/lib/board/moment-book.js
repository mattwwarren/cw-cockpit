import { EVENT_TYPE } from "./diff.js";
import { compareTuple, identityOf, keyOf, ticketOrder } from "./identity.js";
import { createInteraction, readInteractions } from "./moment-interaction.js";
import { DURATION, HOLD_WALK, REVEAL, WHITEOUT } from "./moment-model.js";
import { expired, makePose, sampleBody, samplePulse } from "./moment-pose.js";
import { backlogBody, makeBody } from "./moment-transition.js";

export function createMomentBook() {
  const bodies = new Map(),
    pulses = new Map();
  let interactions = [];
  function clear() {
    bodies.clear();
    pulses.clear();
    interactions = [];
  }
  function advance(transition, at) {
    for (const [key, body] of bodies)
      if (
        expired(body, at) ||
        (body.kind === "evolve" &&
          body.releaseAt !== null &&
          at >= Math.max(body.at + HOLD_WALK + WHITEOUT, body.releaseAt) + REVEAL)
      )
        bodies.delete(key);
    for (const [key, pulse] of pulses) if (at >= pulse.at + DURATION.pulse) pulses.delete(key);
    interactions = interactions.filter((x) => at < x.at + DURATION.interaction);
    const previous = new Map(transition.previousPlacements.map((x) => [x.key, x]));
    const current = new Map(transition.currentPlacements.map((x) => [x.key, x]));
    const claimed = new Set();
    for (const event of transition.events) {
      if (event.type === EVENT_TYPE.CONDITION_CHANGED) {
        pulses.set(event.key, { at, fromCondition: event.fromCondition, toCondition: event.toCondition });
        continue;
      }
      const body = makeBody(event, transition, at, bodies.get(event.key), sampleBody);
      if (body) {
        bodies.set(event.key, body);
        claimed.add(event.key);
      }
    }
    for (const event of transition.events.filter((x) => x.type === EVENT_TYPE.EVOLVED).sort(ticketOrder)) {
      const origin = previous.get(event.key);
      if (!origin) continue;
      const candidates = [...previous.values()]
        .filter((p) => p.key !== origin.key && p.client === origin.client && p.tier === origin.tier)
        .sort(
          (a, b) =>
            Math.abs(a.x + a.px / 2 - (origin.x + origin.px / 2)) -
              Math.abs(b.x + b.px / 2 - (origin.x + origin.px / 2)) ||
            compareTuple([a.ticketId, a.client], [b.ticketId, b.client]),
        );
      if (candidates.length) {
        interactions.push(createInteraction(event, candidates[0], origin, candidates[0], at));
        break;
      }
    }
    const beforeBacklog = new Set(transition.previousBacklog.map((x) => x.key));
    const afterBacklog = new Set(transition.currentBacklog.map((x) => x.key));
    for (const row of transition.current.tickets) {
      const key = keyOf(row.ticketId, row.client);
      if (claimed.has(key)) continue;
      if (!beforeBacklog.has(key) && afterBacklog.has(key))
        bodies.set(key, backlogBody(identityOf(row), "fold", row, at, previous.get(key), bodies.get(key), sampleBody));
      else if (beforeBacklog.has(key) && !afterBacklog.has(key) && row.status === "running")
        bodies.set(key, backlogBody(identityOf(row), "unfold", row, at, current.get(key), bodies.get(key), sampleBody));
      else if (
        !bodies.has(key) &&
        previous.has(key) &&
        current.has(key) &&
        (previous.get(key).x !== current.get(key).x ||
          previous.get(key).y !== current.get(key).y ||
          previous.get(key).px !== current.get(key).px)
      ) {
        bodies.set(key, {
          ...identityOf(row),
          kind: "shift",
          at,
          endAt: at + 0.5,
          from: { x: previous.get(key).x, y: previous.get(key).y, px: previous.get(key).px },
          target: current.get(key),
          spriteFrom: previous.get(key).tier,
          spriteTo: current.get(key).tier,
          condition: row.condition,
          releaseAt: null,
        });
      }
    }
    for (const row of transition.current.tickets)
      if (row.status === "running") {
        const body = bodies.get(keyOf(row.ticketId, row.client));
        if (body?.kind === "evolve" && body.releaseAt === null) body.releaseAt = at;
      }
  }
  function read(at, placements, tickets) {
    const placementByKey = new Map(placements.map((x) => [x.key, x]));
    const ticketByKey = new Map(tickets.map((x) => [keyOf(x.ticketId, x.client), x]));
    const keys = new Set([...bodies.keys(), ...pulses.keys(), ...placementByKey.keys()]);
    const poses = [];
    for (const key of keys) {
      const body = sampleBody(bodies.get(key), at, placementByKey.get(key) ?? bodies.get(key)?.target);
      const pulse = samplePulse(pulses.get(key), at);
      const placement = placementByKey.get(key);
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
      interactions: readInteractions(interactions, at),
    };
  }
  return { advance, clear, read };
}
