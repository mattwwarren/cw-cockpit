import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const exec = promisify(execFile);
const entry = fileURLToPath(new URL("./replay/board-moments.mjs", import.meta.url));
test("replay output is stable across processes and row order", async () => {
  const args = [entry];
  const [first, second, reversed] = await Promise.all([
    exec(process.execPath, args),
    exec(process.execPath, args),
    exec(process.execPath, [entry, "--reverse-rows"]),
  ]);
  assert.equal(first.stdout, second.stdout);
  assert.equal(first.stdout, reversed.stdout);
  const frames = JSON.parse(first.stdout);
  assert.equal(frames.length, 63);
  assert.deepEqual(Object.keys(frames[0]), [
    "now",
    "sequence",
    "placements",
    "backlog",
    "poses",
    "interactions",
    "legends",
  ]);
  assert.deepEqual(
    frames.map(({ now, sequence }) => [now, sequence]),
    Array.from({ length: 7 }, (_, poll) =>
      Array.from({ length: 9 }, (_, offset) => [poll * 2.25 + offset * 0.25, poll + 1]),
    ).flat(),
  );
  assert.deepEqual(
    frames.map((x) => x.sequence),
    Array.from({ length: 7 }, (_, i) => Array(9).fill(i + 1)).flat(),
  );
  const at = (seconds) => frames.find((frame) => frame.now === seconds);
  const pose = (frame, id) => frame.poses.find((item) => item.ticketId === id);
  const placement = (frame, id) => frame.placements.find((item) => item.ticketId === id);
  assert.equal(placement(at(0), "CH-1").tier, 2);
  assert.deepEqual([pose(at(2.25), "CH-1").spriteFrom, pose(at(2.25), "CH-1").spriteTo], [0, 3]);
  assert.equal(pose(at(2.5), "CH-1").kind, "evolve");
  assert.ok(Math.abs(pose(at(3.25), "CH-1").flash - 1 / 3) < Number.EPSILON * 2);
  assert.deepEqual([pose(at(4.25), "CH-1").flash, pose(at(4.25), "CH-1").reveal], [1, 0]);
  assert.deepEqual([pose(at(4.5), "CH-1").flash, pose(at(4.5), "CH-1").reveal], [1, 0]);
  assert.equal(pose(at(4.75), "CH-1").reveal, 5 / 12);
  assert.equal(pose(at(5), "CH-1").reveal, 5 / 6);
  assert.equal(pose(at(5.25), "CH-1"), undefined);
  assert.ok(!at(9).backlog.some((row) => row.ticketId === "LC-1"));
  assert.ok(!at(11.25).placements.some((row) => row.ticketId === "LC-1"));
  assert.equal(pose(at(11.25), "LC-1").kind, "fold");
  assert.equal(pose(at(13.5), "LC-1").kind, "unfold");
  assert.deepEqual([pose(at(13.5), "LC-1").x, pose(at(13.5), "LC-1").y, pose(at(13.5), "LC-1").px], [20, 139, 0]);
});
