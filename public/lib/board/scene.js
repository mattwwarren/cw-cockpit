import { RECOMMEND, STAGES } from "../kinds.js";
import { conditionOf, isEgg, PENDING } from "./evolution.js";
import { ticketOrder } from "./identity.js";
import { collapseForm, idleOffset } from "./idle.js";
import { bodyAt, FIELD, rosterClientAt, tallyAt } from "./layout.js";
import { CONDITIONS, LIVE_STATUS, MOMENT_KIND } from "./moment-model.js";
import { BOARD_HEIGHT, bodyMarks, fitBody, ROSTER_HIT_TOP, spaceCrowdedBodies } from "./scene-geometry.js";
import { CONNECTION, FRESHNESS } from "./snapshot.js";

const { ASCEND, EVOLVE, FOLD, HATCH, PULSE, UNFOLD } = MOMENT_KIND;
const FINALIZE = STAGES.at(-1);
// With status as its sole input, the shared classifier only distinguishes operator gates.
const isGatedStatus = (status) => conditionOf({ status }) !== CONDITIONS.CONTENT;
const overlaps = (a, b) => a.x < b.x + b.px && b.x < a.x + a.px && a.y < b.y + b.px && b.y < a.y + a.px;
export const SCENE_TARGET = Object.freeze({ BODY: "body", ROSTER: "roster", TALLY: "tally" });
/** @type {(key: string, from: number, to: number) => { multiplier?: number, gaits?: string[], idleDigest?: Uint8Array, images?: Record<number, ImageBitmap> } | null} */
const noArt = () => null;

export function projectScene(
  frame,
  { art = noArt, motion = false, gates = Object.freeze([]), gatesFresh = false, background = null } = {},
) {
  const tickets = new Map((frame.display?.tickets ?? []).map((t) => [t.key, t]));
  const placements = new Map(frame.placements.map((p) => [p.key, p]));
  const backlog = new Set(frame.backlog.map((p) => p.key));
  const overflow = new Set(frame.overflow.map((p) => p.key));
  const placed = [];
  const departures = [];
  const needs = [];
  let moving = false;

  function demand(box, from, to) {
    needs.push(Object.freeze({ key: box.key, ticketId: box.ticketId, client: box.client, from, to }));
  }

  function body(box, ticket, pickable, placement) {
    const pose = box.kind ? box : null;
    const from = collapseForm(pose?.spriteFrom ?? box.tier);
    const to = collapseForm(pose?.spriteTo ?? box.tier);
    const assets = art(box.key, from, to);
    demand(box, from, to);
    const form = pose?.reveal > 0 ? to : from;
    const gait = !pose || pose.kind === PULSE ? assets?.gaits?.[form] : null;
    const drift = motion && gait && assets?.idleDigest && assets.images?.[form];
    const idle = drift ? idleOffset(gait, assets.idleDigest, frame.now) : undefined;
    const held =
      pose?.kind === EVOLVE &&
      pose.flash === 1 &&
      pose.reveal === 0 &&
      ticket?.status !== LIVE_STATUS &&
      !pose.ringBurst &&
      pose.ringColorT === 1;
    moving ||= Boolean(drift || (pose && !held));
    const rect = fitBody(box, { placement, ticket, multiplier: assets?.multiplier, idle });
    const status = ticket?.status;
    const cocoon = !pose && (status === PENDING || isGatedStatus(status));
    return {
      key: box.key,
      rect,
      fromImage: motion || !pose ? assets?.images?.[from] : assets?.images?.[to],
      toImage: assets?.images?.[to],
      egg: ticket ? isEgg(ticket) && !pose : false,
      cocoon,
      kind: pose?.kind ?? null,
      reveal: pose?.reveal ?? 1,
      flash: pose?.flash ?? 0,
      ringFrom: pose?.ringOverride ?? pose?.ringFrom ?? ticket?.condition,
      ringTo: pose?.ringOverride ?? pose?.ringTo ?? ticket?.condition,
      ringMix: pose?.ringOverride ? 1 : (pose?.ringColorT ?? 1),
      ringBurst: pose?.ringBurst ?? 0,
      pickable: pickable && rect.px >= 2,
    };
  }

  for (const placement of [...frame.placements].sort(ticketOrder)) {
    const ticket = tickets.get(placement.key);
    const pose = frame.poses.get(placement.key);
    if (!motion || !pose) placed.push(body(placement, ticket, true));
    else if (pose.visible && pose.kind !== FOLD) placed.push(body(pose, ticket, true, placement));
    else if (pose.kind === HATCH || pose.kind === UNFOLD) {
      // The first sample may round a growing body to zero pixels.
      demand(pose, collapseForm(pose.spriteFrom), collapseForm(pose.spriteTo));
      moving = true;
    }
  }
  if (motion) {
    for (const pose of frame.poses.values()) {
      if (!pose.visible || overflow.has(pose.key)) continue;
      if (pose.kind === FOLD || (!placements.has(pose.key) && !backlog.has(pose.key) && !tickets.has(pose.key)))
        departures.push(body(pose, tickets.get(pose.key), false));
    }
  } else {
    // Request both forms before motion is enabled, including a visible FOLD or departure.
    for (const pose of frame.poses.values()) {
      if (overflow.has(pose.key) || (backlog.has(pose.key) && pose.kind !== FOLD)) continue;
      if (pose.visible || pose.kind === HATCH || pose.kind === UNFOLD)
        demand(pose, collapseForm(pose.spriteFrom), collapseForm(pose.spriteTo));
    }
  }

  const stopsByClient = new Map();
  const statics = [];
  const poses = [];
  const stops = [];
  for (const body of placed) {
    const ticket = tickets.get(body.key);
    if (
      body.pickable &&
      (!body.kind || body.kind === PULSE) &&
      ticket?.stage === FINALIZE &&
      ticket.recommend === RECOMMEND.STOP
    ) {
      stops.push(body);
      if (!stopsByClient.has(ticket.client)) stopsByClient.set(ticket.client, []);
      stopsByClient.get(ticket.client).push(body);
    } else {
      (body.kind ? poses : statics).push(body);
    }
  }
  for (const group of stopsByClient.values()) {
    const fitted = spaceCrowdedBodies(group.map((body) => body.rect));
    group.forEach((body, i) => {
      body.rect = fitted[i];
    });
  }
  // Preserve moving-pose priority where it overlaps STOPs. Distant motion cannot obscure resting STOPs.
  const overlappingMove = poses.findIndex(
    (pose) => pose.kind !== PULSE && stops.some((stop) => overlaps(stop.rect, pose.rect)),
  );
  const eligiblePoses = overlappingMove < 0 ? poses : poses.slice(0, overlappingMove);
  const stopIndex =
    eligiblePoses.findLastIndex(
      (pose) =>
        pose.kind === PULSE &&
        tickets.get(pose.key)?.stage === FINALIZE &&
        stops.some((stop) => overlaps(stop.rect, pose.rect)),
    ) + 1;
  const bodies = [...statics, ...poses.slice(0, stopIndex), ...stops, ...poses.slice(stopIndex), ...departures];
  for (const body of bodies) Object.freeze(Object.assign(body, bodyMarks(body.rect, tickets.get(body.key))));
  const hits = Object.freeze(bodies.filter((b) => b.pickable).map(({ key, rect }) => Object.freeze({ key, ...rect })));
  const ascending = new Set(departures.filter((b) => b.kind === ASCEND).map((b) => b.key));
  const legends = frame.legends.filter((l) => l.ageFraction < 1 && !ascending.has(l.key));
  const interactions = motion ? frame.interactions : [];
  const expiry = Math.min(Infinity, ...frame.legends.filter((l) => l.ageFraction < 1).map((l) => l.at + 90));
  return Object.freeze({
    bodies: Object.freeze(bodies),
    placements: hits,
    needs: Object.freeze(needs),
    rosterStrip: frame.rosterStrip,
    tallies: frame.tallies,
    gates,
    gatesFresh,
    background,
    legends: Object.freeze(legends),
    interactions: Object.freeze(interactions),
    stale:
      frame.connection === CONNECTION.DISCONNECTED ||
      Boolean(frame.display && frame.display.freshness !== FRESHNESS.FRESH),
    next: motion && (moving || interactions.length || legends.length) ? frame.now : expiry,
  });
}

// The source reserves the roster strip starting ten pixels above the field edge.
export function sceneTarget(scene, x, y) {
  const waiters = tallyAt(scene, x, y);
  if (waiters.length)
    return { kind: SCENE_TARGET.TALLY, stage: scene.tallies.find((t) => t.tickets === waiters).stage };
  if (x >= FIELD.left && y >= ROSTER_HIT_TOP && y < BOARD_HEIGHT) {
    const name = rosterClientAt(scene, x);
    return name === null ? null : { kind: SCENE_TARGET.ROSTER, name };
  }
  if (x < FIELD.left || x >= FIELD.right || y < FIELD.top || y >= FIELD.bottom) return null;
  const hit = bodyAt(scene, x, y);
  return hit ? { kind: SCENE_TARGET.BODY, key: hit.key } : null;
}
