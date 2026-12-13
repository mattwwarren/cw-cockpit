import { diffSnapshots } from "./diff.js";
import { layoutFrame } from "./layout.js";
import { createLegendRoll } from "./legend.js";
import { createMomentBook } from "./moment-book.js";
import { MOMENT_KIND } from "./moment-model.js";
import { adaptBoard, copyLinks, FRESHNESS } from "./snapshot.js";
import { createWaitLedger, validateTick, waitThreshold } from "./waiting.js";

const RESULT_KIND = Object.freeze({
  BASELINE: "baseline",
  TRANSITION: "transition",
  METADATA_ONLY: "metadata-only",
  IGNORED: "ignored",
  DISCONNECTED: "disconnected",
});
const CONNECTION = Object.freeze({
  LOADING: "loading",
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
});

function freezeData(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeData(child);
    Object.freeze(value);
  }
  return value;
}

const frozenWaitMap = (entries) => {
  const privateEntries = new Map(
    [...entries].map(([key, value]) => [key, Object.freeze({ kind: value.kind, since: value.since })]),
  );
  return Object.freeze({
    get(key) {
      return privateEntries.get(key);
    },
  });
};
const snapshotOf = (display) => ({
  generation: structuredClone(display.generation),
  tickets: display.tickets.map(({ links, ...ticket }) => structuredClone(ticket)),
  terminalEvidence: structuredClone(display.terminalEvidence),
});

function createStep({ now, threshold, validate = true }) {
  if (validate) validateTick(threshold === undefined ? 30 : threshold);
  const transitThreshold = threshold ?? waitThreshold(30),
    ledger = createWaitLedger(),
    legends = createLegendRoll(),
    book = createMomentBook();
  let highOrdinal = null,
    acceptedGeneration = null,
    acceptedDisplay = null,
    transportError = null;
  /** @type {(typeof CONNECTION)[keyof typeof CONNECTION]} */
  let connection = CONNECTION.LOADING;
  let committed = null,
    committedPlacements = [],
    broken = true,
    activeInstance = null;
  const supersededInstances = new Set();
  let projection = projectDisplay();

  function projectDisplay() {
    const tickets = acceptedDisplay?.tickets ?? [];
    const settled = new Map();
    for (const row of tickets) {
      const prior = committed?.tickets.find((t) => t.key === row.key);
      const match = prior && prior.stage === row.stage && prior.status === row.status;
      const stored = match ? ledger.get(row.key) : undefined;
      settled.set(row.key, stored ?? { kind: null, since: null });
    }
    const waitByKey = frozenWaitMap(settled);
    const field = freezeData(layoutFrame(tickets, waitByKey, acceptedDisplay?.clients));
    return { ...field, waitByKey };
  }

  function buildFrame(at) {
    const moments = book.read(at, projection.placements, acceptedDisplay?.tickets ?? []);
    const rising = new Set(
      moments.poses
        .values()
        .filter((pose) => pose.kind === MOMENT_KIND.ASCEND)
        .map((pose) => pose.key),
    );
    return freezeData({
      now: at,
      connection,
      transportError,
      display: acceptedDisplay,
      ruleGeneration: committed ? { ...committed.generation } : null,
      ...projection,
      legends: legends.read(at).filter((legend) => !rising.has(legend.key)),
      ...moments,
    });
  }
  function sample() {
    return buildFrame(now());
  }

  function advance(input) {
    const at = now();
    if (!Number.isSafeInteger(input.requestOrdinal) || (highOrdinal !== null && input.requestOrdinal <= highOrdinal))
      return { kind: RESULT_KIND.IGNORED, frame: buildFrame(at), transition: null };
    highOrdinal = input.requestOrdinal;
    if (Object.hasOwn(input, "transportError")) {
      if (acceptedDisplay && connection !== CONNECTION.DISCONNECTED) {
        const clients = acceptedDisplay.clients.map((client) => ({
          ...client,
          tickets: client.tickets.map((ticket) => ({ ...ticket, links: copyLinks(ticket.links, false) })),
        }));
        acceptedDisplay = freezeData({ ...acceptedDisplay, clients, tickets: clients.flatMap((c) => c.tickets) });
      }
      connection = CONNECTION.DISCONNECTED;
      transportError = String(input.transportError);
      broken = true;
      book.clear();
      return { kind: RESULT_KIND.DISCONNECTED, frame: buildFrame(at), transition: null };
    }
    const display = adaptBoard(input.board);
    const generation = display.generation;
    const sameAcceptedGeneration =
      acceptedGeneration?.instanceId === generation.instanceId && acceptedGeneration.sequence === generation.sequence;
    if (supersededInstances.has(generation.instanceId))
      return { kind: RESULT_KIND.IGNORED, frame: buildFrame(at), transition: null };
    if (activeInstance && generation.instanceId !== activeInstance) supersededInstances.add(activeInstance);
    activeInstance = generation.instanceId;
    if (
      acceptedGeneration &&
      generation.instanceId === acceptedGeneration.instanceId &&
      generation.sequence < acceptedGeneration.sequence
    )
      return { kind: RESULT_KIND.IGNORED, frame: buildFrame(at), transition: null };
    connection = CONNECTION.CONNECTED;
    transportError = null;
    acceptedGeneration = generation;
    acceptedDisplay = freezeData(display);
    const fresh = display.freshness === FRESHNESS.FRESH;
    if (!fresh) broken = true;
    if (
      !fresh ||
      sameAcceptedGeneration ||
      (committed &&
        generation.instanceId === committed.generation.instanceId &&
        generation.sequence === committed.generation.sequence)
    ) {
      if (!fresh) book.clear();
      projection = projectDisplay();
      return { kind: RESULT_KIND.METADATA_ONLY, frame: buildFrame(at), transition: null };
    }
    const contiguous =
      committed &&
      !broken &&
      generation.instanceId === committed.generation.instanceId &&
      generation.sequence === committed.generation.sequence + 1 &&
      display.roster.publishedAt - committed.sources.tasks.dataAt < committed.maxAgeMs &&
      display.roster.publishedAt - committed.sources.peek.dataAt < committed.maxAgeMs;
    const previous = committed;
    const previousPlacements = committedPlacements.map((x) => ({ ...x }));
    const waitChanges = ledger.commit(display.tickets, at, transitThreshold, !contiguous);
    let transition = null;
    if (contiguous) {
      const events = diffSnapshots(previous, display);
      legends.commit(events, previousPlacements, at);
      transition = {
        previous: snapshotOf(previous),
        current: snapshotOf(display),
        events,
        previousBacklog: waitChanges.previousBacklog,
        currentBacklog: waitChanges.currentBacklog,
        previousPlacements,
        currentPlacements: [],
      };
    }
    committed = { ...display, tickets: display.tickets.map(({ links, ...t }) => t) };
    broken = false;
    projection = projectDisplay();
    committedPlacements = projection.placements;
    if (transition) transition.currentPlacements = committedPlacements.map((x) => ({ ...x }));
    if (transition) book.advance(transition, at);
    else book.clear();
    return { kind: transition ? RESULT_KIND.TRANSITION : RESULT_KIND.BASELINE, frame: buildFrame(at), transition };
  }
  return { advance, sample };
}

export function createBoardStep({ now, tickSeconds = 30 }) {
  validateTick(tickSeconds);
  return createStep({ now, threshold: waitThreshold(tickSeconds), validate: false });
}

export function createReplayBoardStep({ now }) {
  return createStep({ now, threshold: 3, validate: false });
}
