import { EVENT_TYPE } from "./diff.js";
import { ticketOrder } from "./identity.js";
import { DURATION, HOLD_WALK, LIVE_STATUS, MOMENT_KIND, REVEAL, WHITEOUT } from "./moment-model.js";
import { CONNECTION, FRESHNESS, sameGeneration } from "./snapshot.js";

export const BASE_FAMILY = null;
const { EVOLVE, ASCEND, SINK } = MOMENT_KIND;

function selected(record, at) {
  const bound = record?.bound;
  return bound ? (at >= bound.cutover ? bound.incoming : bound.outgoing) : (record?.family ?? BASE_FAMILY);
}

function settle(record, at) {
  record.family = selected(record, at);
  if (record.candidate === record.family) record.candidate = null;
  record.bound = null;
}

export function createArtBook() {
  const records = new Map();
  let lastEventGeneration = null;

  function service(frame, replaced = new Set()) {
    for (const [key, record] of records) {
      const pose = frame.poses.get(key);
      if (record.exitAt !== null) {
        if (frame.now >= record.exitAt || !pose) records.delete(key);
      } else if (record.bound && (replaced.has(key) || pose?.kind !== EVOLVE || pose.spriteTo !== record.bound.tier)) {
        settle(record, frame.now);
      }
    }
  }

  function advance({ frame, transition }, reduced = false) {
    const events = transition && !sameGeneration(lastEventGeneration, frame.ruleGeneration) ? transition.events : [];
    if (transition) lastEventGeneration = frame.ruleGeneration;
    const replacements = new Set(
      events
        .filter((event) =>
          [EVENT_TYPE.EVOLVED, EVENT_TYPE.DEVOLVED, EVENT_TYPE.APPEARED, EVENT_TYPE.DEPARTED].includes(event.type),
        )
        .map((event) => event.key),
    );
    service(frame, replacements);
    if (frame.connection !== CONNECTION.CONNECTED || frame.display?.freshness !== FRESHNESS.FRESH) return;

    const keys = new Set(frame.display.tickets.map((row) => row.key));
    for (const [key, record] of records) {
      if (keys.has(key)) continue;
      if (record.exitAt !== null) continue;
      const pose = frame.poses.get(key);
      if (record.bound) settle(record, frame.now);
      record.candidate = null;
      if (pose?.kind === ASCEND || pose?.kind === SINK) record.exitAt = frame.now + DURATION[pose.kind];
      else records.delete(key);
    }
    for (const row of [...frame.display.tickets].sort(ticketOrder)) {
      const record = records.get(row.key);
      if (!record || record.exitAt !== null) {
        records.set(row.key, { family: BASE_FAMILY, candidate: null, bound: null, exitAt: null });
      }
    }
    for (const event of [...events].sort(ticketOrder)) {
      if (event.type !== EVENT_TYPE.EVOLVED) continue;
      const record = records.get(event.key);
      const pose = frame.poses.get(event.key);
      if (!record?.candidate || record.bound || pose?.kind !== EVOLVE) continue;
      record.bound = {
        outgoing: record.family,
        incoming: record.candidate,
        generation: { ...frame.ruleGeneration },
        tier: pose.spriteTo,
        at: frame.now,
        cutover: reduced ? frame.now : frame.now + HOLD_WALK + WHITEOUT,
      };
    }
  }

  return {
    advance,
    service,
    stage(key, family) {
      const record = records.get(key);
      if (record && record.exitAt === null && record.family !== family && !record.bound) record.candidate = family;
    },
    read: (key, at) => selected(records.get(key), at),
    retained() {
      const families = new Set();
      for (const { family, candidate, bound } of records.values()) {
        for (const member of [family, candidate, bound?.incoming, bound?.outgoing]) if (member) families.add(member);
      }
      return families;
    },
    needsBase(key) {
      const record = records.get(key);
      return !record?.family || record.bound?.outgoing === BASE_FAMILY;
    },
    hasBound: () => [...records.values()].some((record) => record.bound),
    deadline(frame) {
      let next = Infinity;
      for (const [key, { bound, exitAt }] of records) {
        if (exitAt !== null) next = Math.min(next, exitAt);
        if (!bound) continue;
        const end = bound.at + HOLD_WALK + WHITEOUT;
        if (bound.cutover > frame.now) next = Math.min(next, bound.cutover);
        if (end > frame.now) next = Math.min(next, end);
        const pose = frame.poses.get(key);
        if (pose?.kind === EVOLVE && pose.reveal > 0) next = Math.min(next, frame.now + REVEAL * (1 - pose.reveal));
        else if (pose?.kind === EVOLVE && frame.display?.tickets.find((row) => row.key === key)?.status === LIVE_STATUS)
          next = Math.min(next, Math.max(frame.now, end) + REVEAL);
      }
      return next;
    },
  };
}
