import { readFile } from "node:fs/promises";
import { createFeed } from "../../cw_feed.mjs";
import { createBoardStep, createReplayBoardStep } from "../../public/lib/board/step.js";
import { board, clock, ticket } from "../board-fixtures.mjs";
import { fakeRun } from "../cw-captures.mjs";

export async function boardFrames({ reverse = false } = {}) {
  const source = JSON.parse(await readFile(new URL("./transitions_demo.json", import.meta.url), "utf8"));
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
      frames.push(frame);
    }
  }
  return frames;
}

// A same-client, same-tier neighbor makes the evolution interaction visible.
export function interactionFrame() {
  const time = clock();
  const step = createBoardStep({ now: time.now });
  const neighbor = ticket({ ticketId: "other" });
  step.advance({ requestOrdinal: 1, board: board({ tickets: [ticket(), neighbor] }) });
  time.advance(1);
  step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [ticket({ stage: "review" }), neighbor] }),
  });
  time.advance(0.2);
  return step.sample();
}

export function overlappingWaitFrame(stage = "impl") {
  const tickets = Array.from({ length: 40 }, (_, i) =>
    ticket({ ticketId: String(i).padStart(2, "0"), stage, stageHighWater: stage }),
  );
  const time = clock();
  const step = createBoardStep({ now: time.now });
  step.advance({ requestOrdinal: 1, board: board({ tickets }) });
  time.set(1);
  step.advance({
    requestOrdinal: 2,
    board: board({ sequence: 2, tickets: [{ ...tickets[0], idleMin: 6 }, ...tickets.slice(1)] }),
  });
  time.set(1.2);
  return step.sample();
}

export function nearbyStopFrame() {
  const tickets = Array.from({ length: 31 }, (_, i) =>
    ticket({
      ticketId: String(i).padStart(2, "0"),
      stage: "finalize",
      stageHighWater: "finalize",
      recommend: i === 9 ? "STOP" : "WAIT",
    }),
  );
  const time = clock();
  const step = createBoardStep({ now: time.now });
  step.advance({ requestOrdinal: 1, board: board({ tickets }) });
  time.set(1);
  step.advance({
    requestOrdinal: 2,
    board: board({
      sequence: 2,
      tickets: tickets.map((row, i) => (i === 5 || i === 7 ? { ...row, idleMin: 6 } : row)),
    }),
  });
  time.set(1.2);
  return step.sample();
}

export function movingStopFrame(kind = "evolve", stopAt = 39) {
  const tickets = Array.from({ length: 40 }, (_, i) =>
    ticket({
      ticketId: String(i).padStart(2, "0"),
      stage: "finalize",
      stageHighWater: "finalize",
      recommend: i === stopAt ? "STOP" : "WAIT",
    }),
  );
  const time = clock();
  const step = createBoardStep({ now: time.now });
  let sequence = 0;
  const advance = (tickets) => step.advance({ requestOrdinal: ++sequence, board: board({ sequence, tickets }) });
  const initial = [
    ticket({
      ...tickets[0],
      ...(kind === "unfold" ? { status: "pending" } : { stage: "review", stageHighWater: "review" }),
    }),
    ...tickets.slice(1),
  ];
  advance(initial);
  if (kind === "unfold") {
    time.set(151);
    advance(initial);
  }
  const start = time.now() + 1;
  time.set(start);
  advance(tickets);
  time.set(start + (kind === "unfold" ? 0.5 : 0.8));
  advance([tickets[0], { ...tickets[1], idleMin: 6 }, ...tickets.slice(2)]);
  time.set(start + (kind === "unfold" ? 0.75 : 0.9));
  return step.sample();
}

export function crowdedFinalizeFrame() {
  const tickets = Array.from({ length: 547 }, (_, i) =>
    ticket({ ticketId: String(i).padStart(3, "0"), stage: "finalize", recommend: i >= 543 ? "STOP" : "WAIT" }),
  );
  return createBoardStep({ now: () => 0 }).advance({ requestOrdinal: 1, board: board({ tickets }) }).frame;
}

export function mixedFinalizeFrame(edge, { pulse = false, evolve = false } = {}) {
  if (edge === "dense") {
    const tickets = Array.from({ length: 547 }, (_, i) =>
      ticket({
        ticketId: String(i).padStart(3, "0"),
        client: i < 4 ? "cockpit" : i < 254 ? "alpha" : "zulu",
        stage: "finalize",
        recommend: i < 4 ? "STOP" : "WAIT",
      }),
    );
    const time = clock();
    const step = createBoardStep({ now: time.now });
    if (evolve) tickets.push(ticket({ ticketId: "!", client: "distant" }));
    const { frame } = step.advance({ requestOrdinal: 1, board: board({ tickets }) });
    if (!pulse) return frame;
    time.set(1);
    step.advance({
      requestOrdinal: 2,
      board: board({
        sequence: 2,
        tickets: tickets.map((row) => {
          if (row.client === "distant") return { ...row, stage: "review", stageHighWater: "review" };
          return row.ticketId === "244" ? { ...row, idleMin: 6 } : row;
        }),
      }),
    });
    time.set(1.3);
    return step.sample();
  }
  const tickets = ["543", "544", "545", "546", "999"].map((ticketId) =>
    ticket({ ticketId, stage: "finalize", recommend: ticketId === "999" ? "WAIT" : "STOP" }),
  );
  const { frame } = createBoardStep({ now: () => 0 }).advance({ requestOrdinal: 1, board: board({ tickets }) });
  return {
    ...frame,
    placements: frame.placements.map((box, i) => ({
      ...box,
      x: edge === "left" ? 40 + i : 586 - Math.abs(i - 3),
      y: 48,
    })),
  };
}
