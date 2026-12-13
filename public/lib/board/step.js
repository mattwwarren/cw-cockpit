import { diffSnapshots } from "./diff.js";
import { keyOf } from "./identity.js";
import { layoutFrame } from "./layout.js";
import { createLegendRoll } from "./legend.js";
import { adaptBoard, FRESHNESS } from "./snapshot.js";
import { createWaitLedger, validateTick, waitThreshold } from "./waiting.js";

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

export function createBoardStep({ now, tickSeconds = 30 }) {
  validateTick(tickSeconds);
  const threshold = waitThreshold(tickSeconds),
    ledger = createWaitLedger(),
    legends = createLegendRoll();
  let highOrdinal = 0,
    acceptedGeneration = null,
    acceptedDisplay = null,
    connection = "loading",
    transportError = null;
  let committed = null,
    committedPlacements = [],
    broken = true,
    activeInstance = null;
  const supersededInstances = new Set();

  function buildFrame(at) {
    let display = acceptedDisplay ? structuredClone(acceptedDisplay) : null;
    if (connection === "disconnected" && display) {
      display = {
        ...display,
        clients: display.clients.map((c) => ({
          ...c,
          tickets: c.tickets.map((t) => ({
            ...t,
            links: { ...t.links, stale: true, targets: { worker: null, parent: null } },
          })),
        })),
        tickets: display.tickets.map((t) => ({
          ...t,
          links: { ...t.links, stale: true, targets: { worker: null, parent: null } },
        })),
      };
    }
    const settled = new Map();
    if (display)
      for (const row of display.tickets) {
        const prior = committed?.tickets.find((t) => keyOf(t.ticketId, t.client) === keyOf(row.ticketId, row.client));
        const stored = ledger.get(keyOf(row.ticketId, row.client));
        const match =
          prior && prior.key === row.key && prior.stage === row.stage && prior.status === row.status && stored;
        settled.set(row.key, match ? stored : { kind: null, since: null });
      }
    const waitByKey = frozenWaitMap(settled);
    const field = display
      ? layoutFrame(display.tickets, waitByKey, display.clients)
      : { placements: [], overflow: [], backlog: [], rosterStrip: [], tallies: [] };
    return {
      now: at,
      connection,
      transportError,
      display,
      ruleGeneration: committed ? { ...committed.generation } : null,
      ...field,
      waitByKey,
      legends: legends.read(at),
    };
  }
  function sample() {
    return buildFrame(now());
  }

  function advance(input) {
    const at = now();
    if (!Number.isSafeInteger(input.requestOrdinal) || input.requestOrdinal <= highOrdinal)
      return { kind: "ignored", frame: buildFrame(at), transition: null };
    highOrdinal = input.requestOrdinal;
    if (Object.hasOwn(input, "transportError")) {
      connection = "disconnected";
      transportError = String(input.transportError);
      broken = true;
      const result = buildFrame(at);
      return { kind: "disconnected", frame: result, transition: null };
    }
    const display = adaptBoard(input.board);
    const generation = display.generation;
    const sameAcceptedGeneration =
      acceptedGeneration?.instanceId === generation.instanceId && acceptedGeneration.sequence === generation.sequence;
    if (supersededInstances.has(generation.instanceId))
      return { kind: "ignored", frame: buildFrame(at), transition: null };
    if (activeInstance && generation.instanceId !== activeInstance) supersededInstances.add(activeInstance);
    activeInstance = generation.instanceId;
    if (
      acceptedGeneration &&
      generation.instanceId === acceptedGeneration.instanceId &&
      generation.sequence < acceptedGeneration.sequence
    )
      return { kind: "ignored", frame: buildFrame(at), transition: null };
    connection = "connected";
    transportError = null;
    acceptedGeneration = generation;
    acceptedDisplay = display;
    if (display.freshness !== FRESHNESS.FRESH) {
      broken = true;
      const result = buildFrame(at);
      return { kind: "metadata-only", frame: result, transition: null };
    }
    if (sameAcceptedGeneration) {
      const result = buildFrame(at);
      return { kind: "metadata-only", frame: result, transition: null };
    }
    if (
      committed &&
      generation.instanceId === committed.generation.instanceId &&
      generation.sequence === committed.generation.sequence
    ) {
      const result = buildFrame(at);
      return { kind: "metadata-only", frame: result, transition: null };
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
    const waitChanges = ledger.commit(display.tickets, at, threshold, !contiguous);
    let transition = null,
      kind = "baseline";
    if (contiguous) {
      kind = "transition";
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
    const after = buildFrame(at);
    committedPlacements = after.placements.map((x) => ({ ...x }));
    if (transition) transition.currentPlacements = committedPlacements.map((x) => ({ ...x }));
    return { kind, frame: after, transition };
  }
  return { advance, sample };
}
