import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createFeed } from "../../cw_feed.mjs";
import { ticketOrder } from "../../public/lib/board/identity.js";
import { createReplayBoardStep } from "../../public/lib/board/step.js";
import { clock } from "../board-fixtures.mjs";
import { fakeRun } from "../cw-captures.mjs";

const source = JSON.parse(await readFile(new URL("./transitions_demo.json", import.meta.url), "utf8"));
const reverse = process.argv.includes("--reverse-rows");
let selectedPoll = source[0];
const ms = clock(0);
const { run } = fakeRun({
  tasks: () => selectedPoll.tasks,
  peek: () => selectedPoll.peek,
  status: () => selectedPoll.status,
  sessions: () => [],
});
const feed = createFeed({ run, now: ms.now, intervalMs: 1000 });
const step = createReplayBoardStep({ now: () => ms.now() / 1000 });
const frames = [];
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
for (let i = 0; i < source.length; i++) {
  ms.set(i * 2250);
  const record = source[i];
  selectedPoll = {
    tasks: reverse ? [...record.tasks].reverse() : record.tasks,
    peek: reverse ? [...record.peek].reverse() : record.peek,
    status: record.status,
  };
  const response = await feed.get({ wait: true });
  const result = step.advance({ requestOrdinal: i + 1, board: response.board });
  for (let j = 0; j < 9; j++) {
    if (j) {
      ms.set(i * 2250 + j * 250);
    }
    const frame = j ? step.sample() : result.frame;
    frames.push({
      now: frame.now,
      sequence: frame.ruleGeneration?.sequence ?? null,
      placements: frame.placements.map(placement).sort(ticketOrder),
      backlog: frame.backlog.map(identity).sort(ticketOrder),
      poses: frame.poses.values().map(poseRecord).sort(ticketOrder),
      interactions: frame.interactions.map(interaction),
      legends: frame.legends.map(legend).sort(ticketOrder),
    });
  }
}
assert.equal(frames.length, 63);
process.stdout.write(`${JSON.stringify(frames)}\n`);
