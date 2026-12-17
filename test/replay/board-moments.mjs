import assert from "node:assert/strict";
import { ticketOrder } from "../../public/lib/board/identity.js";
import { boardFrames } from "./board-frames.mjs";

const poseRecord = (pose) => ({
  key: pose.key,
  ticketId: pose.ticketId,
  client: pose.client,
  kind: pose.kind,
  x: pose.x,
  y: pose.y,
  px: pose.px,
  spriteFrom: pose.spriteFrom,
  spriteTo: pose.spriteTo,
  flash: pose.flash,
  reveal: pose.reveal,
  ringFrom: pose.ringFrom,
  ringTo: pose.ringTo,
  ringColorT: pose.ringColorT,
  ringBurst: pose.ringBurst,
  ringOverride: pose.ringOverride,
  visible: pose.visible,
});
const identity = ({ key, ticketId, client }) => ({ key, ticketId, client });
const placement = ({ key, ticketId, client, tier, x, y, px }) => ({ key, ticketId, client, tier, x, y, px });
const legend = ({ key, ticketId, client, tier, at, x, ageFraction }) => ({
  key,
  ticketId,
  client,
  tier,
  at,
  x,
  ageFraction,
});
const interaction = ({ pair, x, y, progress }) => ({ pair, x, y, progress });
const samples = await boardFrames({ reverse: process.argv.includes("--reverse-rows") });
const frames = samples.map((frame) => ({
  now: frame.now,
  sequence: frame.ruleGeneration?.sequence ?? null,
  placements: frame.placements.map(placement).sort(ticketOrder),
  backlog: frame.backlog.map(identity).sort(ticketOrder),
  poses: frame.poses.values().map(poseRecord).sort(ticketOrder),
  interactions: frame.interactions.map(interaction),
  legends: frame.legends.map(legend).sort(ticketOrder),
}));
assert.equal(frames.length, 63);
process.stdout.write(`${JSON.stringify(frames)}\n`);
