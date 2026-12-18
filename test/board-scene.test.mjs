import assert from "node:assert/strict";
import { test } from "node:test";
import { ticketOrder } from "../public/lib/board/identity.js";
import { createBoardStep } from "../public/lib/board/step.js";
import { board, ticket } from "./board-fixtures.mjs";

test("static cocoons follow gated statuses independently of ticket recommendations", async () => {
  const { projectScene } = await import("../public/lib/board/scene.js");
  const step = createBoardStep({ now: () => 0 });
  const { frame } = step.advance({
    requestOrdinal: 1,
    board: board({
      tickets: [
        ticket({ ticketId: "1", status: "blocked_on_user", recommend: "STOP" }),
        ticket({ ticketId: "2", status: "awaiting_operator_signoff" }),
        ticket({ ticketId: "3", status: "pending" }),
        ticket({ ticketId: "4", recommend: "PEEK" }),
        ticket({ ticketId: "5", recommend: "STOP" }),
        ticket({ ticketId: "6", idleMin: 20 }),
      ],
    }),
  });
  const { bodies } = projectScene(frame);
  assert.deepEqual(
    bodies.map(({ cocoon, ringTo }) => [cocoon, ringTo]),
    [
      [true, "critical"],
      [true, "agitated"],
      [true, "content"],
      [false, "agitated"],
      [false, "critical"],
      [false, "sleeping"],
    ],
  );
});

test("paint order and fitted picks share the live field, with roster precedence in the overlap", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const step = createBoardStep({ now: () => 0 });
  const { frame } = step.advance({
    requestOrdinal: 1,
    board: board({ tickets: [ticket({ stage: null, attempts: 9 })] }),
  });
  const placement = { ...frame.placements[0], x: 50, y: 302, px: 10 };
  const scene = projectScene({ ...frame, placements: [placement] });
  assert.equal(scene.bodies[0].pips.length, 8);
  assert.deepEqual(sceneTarget(scene, 52, 307), { kind: "body", key: placement.key });
  assert.deepEqual(sceneTarget(scene, 52, 308), { kind: "roster", name: placement.client });
  assert.equal(sceneTarget(scene, 39, 310), null);
  assert.ok(Object.isFrozen(scene.bodies[0].rect));
});

test("scaled boxes share exact fitted bounds and wear remains independent of the sprite", async () => {
  const { boardPoint, boardViewport, fitBody } = await import("../public/lib/board/scene-geometry.js");
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const step = createBoardStep({ now: () => 0 });
  const { frame } = step.advance({
    requestOrdinal: 1,
    board: board({
      tickets: [0, 1, 9, 2].map((attempts, i) =>
        ticket({ ticketId: String(i), stage: "finalize", recommend: "STOP", attempts }),
      ),
    }),
  });
  for (const multiplier of [0.75, 1.25]) {
    const scene = projectScene(frame, { art: () => ({ multiplier }) });
    assert.deepEqual(
      scene.bodies.map((b) => b.pips.length),
      [0, 1, 8, 2],
    );
    for (const { key, rect, pips } of scene.bodies) {
      assert.equal(rect.px, Math.round(54 * multiplier));
      assert.equal(sceneTarget(scene, rect.x + 2, rect.y + 2)?.key, key);
      assert.ok(pips.every((pip) => pip.y === rect.y + rect.px + 2));
    }
  }
  const oversized = fitBody({ kind: "fold", x: 20, y: 110, px: 54, spriteTo: 0 }, { multiplier: 1.25 });
  assert.deepEqual(oversized, { x: 13, y: 103, px: 68 });
  const view = boardViewport(512, 360, 5);
  assert.equal(view.deviceScale, 2);
  assert.equal(boardPoint(view, 20, 35), null);
  assert.deepEqual(boardPoint(view, 40, 76), { x: 50, y: 50 });
});

test("sampled replay preserves pass order and continues through rounded motion", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { boardFrames, interactionFrame } = await import("./replay/board-frames.mjs");
  const frames = await boardFrames();
  const reversed = await boardFrames({ reverse: true });
  const render = (frame) => projectScene(frame, { motion: true });
  const capture = frames.map(render);
  assert.deepEqual(
    reversed.map(render).map(({ bodies }) => bodies),
    capture.map(({ bodies }) => bodies),
  );
  assert.deepEqual(render(frames[5]), capture[5]);
  const fold = capture.flatMap((scene) => scene.bodies).find(({ kind, rect }) => kind === "fold" && rect.x < 40);
  assert.ok(fold);
  assert.equal(fold.pickable, false);
  assert.ok(render(interactionFrame()).interactions[0]?.progress > 0);
  assert.ok(capture.some((scene) => scene.legends.length));
  const evolve = frames.find((frame) =>
    frame.poses.values().some((p) => p.kind === "evolve" && p.flash === 1 && p.reveal === 0),
  );
  const active = evolve.poses.values().find((p) => p.kind === "evolve");
  const isolate = (pose, status) => ({
    ...evolve,
    display: {
      ...evolve.display,
      tickets: evolve.display.tickets.map((row) => (row.key === pose.key ? { ...row, status } : row)),
    },
    poses: { values: () => [pose], get: (key) => (key === pose.key ? pose : null) },
    interactions: [],
    legends: [],
  });
  const hold = isolate({ ...active, flash: 1, reveal: 0, ringBurst: 0, ringColorT: 1 }, "reviewing");
  assert.equal(render(hold).next, Infinity);
  const release = isolate({ ...active, flash: 1, reveal: 0, ringBurst: 0, ringColorT: 1 }, "running");
  assert.equal(render(release).next, release.now);
  const walk = isolate({ ...active, flash: 0, reveal: 0, ringBurst: 0, ringColorT: 1 }, "reviewing");
  assert.equal(render(walk).next, walk.now);
  assert.deepEqual(render(walk).bodies, render({ ...walk, now: walk.now + 0.01 }).bodies);
  const hatching = isolate({ ...active, kind: "hatch", visible: false, px: 0 }, "running");
  const hatch = render(hatching);
  assert.equal(hatch.next, hatching.now);
  assert.ok(hatch.needs.some(({ key }) => key === active.key));
  assert.ok(!hatch.placements.some(({ key }) => key === active.key));
  const livePlacement = walk.placements.find((placement) => placement.key === active.key);
  const unfold = { ...active, kind: "unfold", x: 28, y: livePlacement.y, px: 26, flash: 1, reveal: 1 };
  const unfolding = render(isolate(unfold, "running"));
  assert.equal(sceneTarget(unfolding, 38, unfold.y + 1), null);
  assert.equal(sceneTarget(unfolding, 44, unfold.y + 1)?.key, active.key);
});

test("an overlapping WAIT pulse wins the pick against resting WAIT bodies", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { overlappingWaitFrame } = await import("./replay/board-frames.mjs");
  for (const stage of ["impl", "finalize"]) {
    const frame = overlappingWaitFrame(stage);
    const [pulse] = frame.poses.values();
    assert.equal(pulse.kind, "pulse");
    assert.ok(frame.display.tickets.every(({ recommend }) => recommend === "WAIT"));
    const peer = frame.placements[1];
    const x = peer.x + 2;
    const y = pulse.y + pulse.px / 2;
    assert.equal(sceneTarget(projectScene(frame), x, y)?.key, peer.key);
    const scene = projectScene(frame, { motion: true });
    assert.equal(scene.bodies.at(-1).key, pulse.key, stage);
    assert.equal(sceneTarget(scene, x, y)?.key, pulse.key, stage);
  }
});

test("a distant finalize STOP preserves ordinary live-pose priority", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { movingStopFrame } = await import("./replay/board-frames.mjs");
  const frame = movingStopFrame();
  const [evolve, pulse] = frame.poses.values();
  assert.equal(evolve.kind, "evolve");
  assert.equal(pulse.kind, "pulse");
  for (const multiplier of [0.75, 1, 1.25]) {
    const scene = projectScene(frame, { motion: true, art: () => ({ multiplier }) });
    const livePoses = scene.bodies.filter(({ kind }) => kind);
    assert.deepEqual(
      livePoses.map(({ key }) => key),
      [evolve.key, pulse.key],
    );
    assert.equal(sceneTarget(scene, 70, 70)?.key, pulse.key);
  }
});

test("resting STOP priority stays below simultaneous moving and pulsing poses", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { fitBody } = await import("../public/lib/board/scene-geometry.js");
  const { movingStopFrame } = await import("./replay/board-frames.mjs");
  for (const kind of ["unfold", "evolve"]) {
    const frame = movingStopFrame(kind, 2);
    const [moving, pulse] = frame.poses.values();
    const stop = frame.display.tickets.find(({ recommend }) => recommend === "STOP");
    assert.deepEqual([moving.kind, pulse.kind], [kind, "pulse"]);
    for (const multiplier of [0.75, 1, 1.25]) {
      const scene = projectScene(frame, { motion: true, art: () => ({ multiplier }) });
      const bounds = [stop, moving, pulse].map(({ key }) => scene.bodies.find((body) => body.key === key).rect);
      for (const pose of [moving, pulse]) {
        const placement = frame.placements.find(({ key }) => key === pose.key);
        const ticket = frame.display.tickets.find(({ key }) => key === pose.key);
        assert.deepEqual(
          scene.bodies.find(({ key }) => key === pose.key).rect,
          fitBody(pose, { placement, ticket, multiplier }),
        );
      }
      const x = Math.max(...bounds.map((rect) => rect.x)) + 1;
      const y = Math.max(...bounds.map((rect) => rect.y)) + 1;
      assert.ok(
        bounds.every((rect) => x < rect.x + rect.px && y < rect.y + rect.px),
        `${kind}: actual overlap`,
      );
      assert.deepEqual(
        scene.bodies.slice(-3).map(({ key }) => key),
        [stop.key, moving.key, pulse.key],
      );
      assert.equal(sceneTarget(scene, x, y)?.key, pulse.key);
    }
  }
});

test("a nearby STOP preserves the paint and pick priority of overlapping WAIT pulses", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { nearbyStopFrame } = await import("./replay/board-frames.mjs");
  const frame = nearbyStopFrame();
  const [first, later] = frame.poses.values();
  assert.deepEqual(
    frame.poses.values().map(({ kind }) => kind),
    ["pulse", "pulse"],
  );
  const stop = frame.display.tickets.find(({ recommend }) => recommend === "STOP");
  for (const multiplier of [0.75, 1, 1.25]) {
    const scene = projectScene(frame, { motion: true, art: () => ({ multiplier }) });
    const [firstRect, laterRect, stopRect] = [first, later, stop].map(
      ({ key }) => scene.bodies.find((body) => body.key === key).rect,
    );
    assert.ok(firstRect.x + firstRect.px <= stopRect.x, "only the later pulse overlaps the STOP");
    for (const [left, right, key] of [
      [firstRect, laterRect, later.key],
      [laterRect, stopRect, stop.key],
    ]) {
      const x = right.x + 1;
      const y = Math.max(left.y, right.y) + 1;
      assert.ok(x < left.x + left.px && y < Math.min(left.y + left.px, right.y + right.px));
      assert.equal(sceneTarget(scene, x, y)?.key, key);
    }
    assert.deepEqual(
      scene.bodies.slice(-3).map(({ key }) => key),
      [first.key, later.key, stop.key],
    );
  }
});

test("four overlapping finalize STOP bodies keep individual fitted activation strips", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { crowdedFinalizeFrame } = await import("./replay/board-frames.mjs");
  const frame = crowdedFinalizeFrame();
  for (const multiplier of [0.75, 1.25]) {
    const scene = projectScene(frame, { art: () => ({ multiplier }) });
    const crowded = scene.bodies.slice(-4);
    assert.equal(new Set(crowded.map((body) => body.rect.x)).size, 4);
    for (const { key, rect, ringTo } of crowded) {
      assert.equal(ringTo, "critical");
      assert.equal(sceneTarget(scene, rect.x + 0.25, rect.y + 15)?.key, key);
    }
    const last = crowded.at(-1);
    assert.equal(sceneTarget(scene, last.rect.x + 1, last.rect.y + 15)?.key, last.key);
  }

  const { bindArtIdentity } = await import("../public/lib/board/art-identity.js");
  const art = new Map();
  for (const { key, client, ticketId } of frame.placements.slice(-4)) {
    const { family, idleDigest } = await bindArtIdentity(client, ticketId, ["a", "b"]);
    art.set(key, {
      multiplier: family === "a" ? 0.75 : 1.25,
      idleDigest,
      gaits: [null, null, null, "biped"],
      images: { 3: {} },
    });
  }
  const sampledBounds = new Set();
  for (let ms = 0; ms <= 1500; ms += 10) {
    const scene = projectScene({ ...frame, now: ms / 1000 }, { motion: true, art: (key) => art.get(key) });
    const crowded = scene.bodies.slice(-4);
    sampledBounds.add(JSON.stringify(crowded.map(({ rect }) => rect)));
    assert.deepEqual(new Set(crowded.map(({ rect }) => rect.px)), new Set([41, 68]));
    for (const { key, rect } of crowded) {
      assert.equal(sceneTarget(scene, rect.x + 2, rect.y + 15)?.key, key, `at ${ms} ms`);
    }
  }
  assert.ok(sampledBounds.size > 1, "the fitted bodies still move through the gait cycle");
});

test("four mixed-size STOP bodies stay pickable at the field edges and in a dense A3 layout", async () => {
  const { projectScene, sceneTarget } = await import("../public/lib/board/scene.js");
  const { bindArtIdentity } = await import("../public/lib/board/art-identity.js");
  const { fitBody } = await import("../public/lib/board/scene-geometry.js");
  const { idleOffset } = await import("../public/lib/board/idle.js");
  const { mixedFinalizeFrame } = await import("./replay/board-frames.mjs");
  for (const variant of ["left", "right", "dense", "dense-evolve"]) {
    const evolve = variant === "dense-evolve";
    const edge = evolve ? "dense" : variant;
    const frame = mixedFinalizeFrame(edge);
    const pulsing = edge === "dense" ? mixedFinalizeFrame(edge, { pulse: true, evolve }) : null;
    const tickets = new Map(frame.display.tickets.map((row) => [row.key, row]));
    const ordered = [...frame.placements].sort(ticketOrder);
    const stopsInOrder = ordered.filter(({ key }) => tickets.get(key).recommend === "STOP");
    const waits = ordered.filter(({ key }) => tickets.get(key).recommend === "WAIT");
    const art = new Map();
    for (const { key, client, ticketId } of frame.placements) {
      const { family, idleDigest } = await bindArtIdentity(client, ticketId, ["a", "b"]);
      art.set(key, {
        multiplier: family === "a" ? 0.75 : 1.25,
        idleDigest,
        gaits: [null, null, null, "biped"],
        images: { 3: {} },
      });
    }
    for (let ms = 0; ms <= 1500; ms += 10) {
      const now = ms / 1000;
      const options = { motion: true, art: (key) => art.get(key) };
      const sample = pulsing?.now === now ? pulsing : { ...frame, now };
      const pulse = sample.poses.values().find(({ kind }) => kind === "pulse");
      const scene = projectScene(sample, options);
      if (sample === pulsing) {
        assert.equal(pulse.kind, "pulse");
        const body = scene.bodies.find(({ key }) => key === pulse.key);
        assert.deepEqual([body.ringFrom, body.ringTo, body.ringBurst], ["content", "dozing", pulse.ringBurst]);
        assert.ok(body.ringBurst > 0);
      }
      const bounds = new Map(scene.bodies.map(({ key, rect }) => [key, rect]));
      if (sample === pulsing && evolve) {
        const [moving] = sample.poses.values();
        assert.equal(moving.kind, "evolve");
        const placement = sample.placements.find(({ key }) => key === moving.key);
        const ticket = sample.display.tickets.find(({ key }) => key === moving.key);
        assert.deepEqual(bounds.get(moving.key), fitBody(moving, { placement, ticket }));
        assert.ok(stopsInOrder.every(({ key }) => bounds.get(key).y + bounds.get(key).px < moving.y));
      }
      for (const box of waits) {
        const { multiplier, idleDigest } = art.get(box.key);
        assert.deepEqual(
          bounds.get(box.key),
          fitBody(box, { ticket: tickets.get(box.key), multiplier, idle: idleOffset("biped", idleDigest, now) }),
        );
      }
      const stops = scene.bodies.filter(({ ringTo }) => ringTo === "critical");
      assert.equal(stops.length, 4);
      assert.deepEqual(new Set(stops.map(({ rect }) => rect.px)), new Set([41, 68]));
      for (const { key, rect } of stops) {
        const positions = Array.from({ length: rect.px - 3 }, (_, i) => i + 0.25);
        const wins = positions.some((dx) =>
          positions.some((dy) =>
            [0, 3.5].every((u) =>
              [0, 3.5].every((v) => sceneTarget(scene, rect.x + dx + u, rect.y + dy + v)?.key === key),
            ),
          ),
        );
        assert.ok(wins, `${key} has an exposed point in the ${variant} layout at ${ms} ms`);
      }
      assert.deepEqual(
        scene.bodies.map(({ key }) => key),
        [...waits.filter(({ key }) => key !== pulse?.key), ...sample.poses.values(), ...stopsInOrder].map(
          ({ key }) => key,
        ),
      );
    }
    const [placement] = waits;
    const pose = { ...placement, kind: "unfold", x: 20, y: 48, px: 40, spriteFrom: 0, spriteTo: 5, visible: true };
    const scene = projectScene(
      { ...frame, poses: { get: (key) => (key === pose.key ? pose : null), values: () => [pose] } },
      { motion: true, art: (key) => art.get(key) },
    );
    assert.equal(scene.bodies.at(-1).key, pose.key, "the moving UNFOLD stays in the live-pose pass");
    assert.deepEqual(
      scene.bodies.at(-1).rect,
      fitBody(pose, { placement, ticket: tickets.get(pose.key), multiplier: art.get(pose.key).multiplier }),
    );
  }
});

test("a static completed legend schedules just its expiry", async () => {
  const { projectScene } = await import("../public/lib/board/scene.js");
  const { boardFrames } = await import("./replay/board-frames.mjs");
  const frame = (await boardFrames()).find((item) => item.legends.length);
  const [legend] = frame.legends;
  const scene = projectScene(frame);
  assert.equal(scene.next, legend.at + 90);
  const expired = projectScene({ ...frame, now: legend.at + 90, legends: [{ ...legend, ageFraction: 1 }] });
  assert.equal(expired.next, Infinity);
  assert.equal(expired.legends.length, 0);
});
