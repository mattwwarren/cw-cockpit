import {
  buildView,
  keyOf,
  parseSnapshot,
  TERMINAL_STATUSES,
  ticketFromPeekOnly,
  ticketFromTask,
} from "./cw-projection.mjs";
import { resolveSessionLinks } from "./cw-session-links.mjs";

/** @typedef {"tasks" | "peek" | "status" | "sessions"} SourceName */
/** @typedef {Record<string, unknown>} JsonObject */
/** @typedef {{ok: boolean, data: unknown, attemptAt: number, settledAt: number, okAt: number | null, error: string | null}} Outcome */
/** @typedef {{ok: boolean, attemptAt: number | null, settledAt: number | null, okAt: number | null, dataAt: number | null, stale: boolean, error: string | null}} SourceMeta */
/** @typedef {"worker" | "parent"} Role */
/** @template T @typedef {{worker: T | null, parent: T | null}} RolePair */
/** @typedef {{cwSessionId: unknown, label: string}} HistoricalIdentity */
/** @typedef {{id: string, signature: string}} Binding */
/** @typedef {{surfaceRef: string, expectedSessionId: string, binding: unknown[]}} RawTarget */
/** @typedef {{surfaceRef: string, expectedSessionId: string, bindingId: string}} LinkTarget */
/** @typedef {{stale: boolean, state: string, current: RolePair<unknown>, historical: RolePair<HistoricalIdentity>, targets: RolePair<LinkTarget>}} BoardLinks */
/** @typedef {import("./cw-projection.mjs").Ticket & {links: BoardLinks, taskBacked?: boolean}} BoardTicket */
/** @typedef {{sequence: number, outcome: Outcome}} Settled */
/** @typedef {{name: string, attention: "blocked" | "needs_you" | "fine", laneCap: boolean, tag: string | null, detail: string[], tickets: (Omit<import("./cw-projection.mjs").Ticket, "session" | "surface"> & {links: BoardLinks})[]}} BoardClientView */
/** @typedef {{instanceId: string, sequence: number, roster: {state: string, publishedAt: number | null, stale: boolean}, maxAgeMs: number, sources: Record<SourceName, SourceMeta>, clients: BoardClientView[], terminalEvidence: {ticketId: string, client: string, status: string, disposition: string | null}[]}} BoardSnapshot */
/** @param {unknown} value @returns {value is JsonObject} */
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** @template T @returns {RolePair<T>} */
const rolePair = () => ({ worker: null, parent: null });
const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

/** Stateful publication model for the additive /api/cw board projection. */
/** @param {{now: () => number, intervalMs: number}} deps */
export function createBoard({ now, intervalMs }) {
  const instanceId = uuid();
  const maxAgeMs = intervalMs * 3;
  /** @type {SourceName[]} */
  /** @type {SourceName[]} */
  const names = ["tasks", "peek", "status", "sessions"];
  /** @type {Record<SourceName, SourceMeta>} */
  const sources = /** @type {Record<SourceName, SourceMeta>} */ (
    Object.fromEntries(
      names.map((name) => [
        name,
        { ok: false, attemptAt: null, settledAt: null, okAt: null, dataAt: null, stale: true, error: null },
      ]),
    )
  );
  /** @type {Record<SourceName, unknown | null>} */
  const selected = { tasks: null, peek: null, status: null, sessions: null };
  /** @type {Record<"tasks" | "peek", Settled | null>} */
  const latest = { tasks: null, peek: null };
  const seq = { tasks: 0, peek: 0 };
  const consumed = { tasks: 0, peek: 0 };
  let sequence = 0;
  /** @type {number | null} */
  let publishedAt = null;
  let rosterState = "empty";
  let hasPair = false;
  /** @type {{ticketId: string, client: string, status: string, disposition: string | null}[]} */
  let terminalEvidence = [];
  let provisionalRows = new Map();
  let provisionalSuppressed = new Set();
  /** @type {Map<string, BoardTicket>} */
  let members = new Map();
  /** @type {Map<string, RolePair<HistoricalIdentity>>} */
  const history = new Map();
  /** @type {Map<string, RolePair<Binding>>} */
  const bindings = new Map();
  let bindingCounter = 0;

  /** @param {unknown} tasks */
  function terminalRows(tasks) {
    const byKey = new Map();
    for (const row of Array.isArray(tasks) ? tasks : []) {
      if (!isObj(row)) continue;
      const status = String(row.status || "pending");
      if (!TERMINAL_STATUSES.has(status)) continue;
      const ticketId = String(row.ticket_id ?? "?");
      const client = String(row.client ?? "?");
      const key = keyOf(ticketId, client);
      const disposition = typeof row.disposition === "string" ? row.disposition : null;
      const outcomes = byKey.get(key) ?? new Map();
      outcomes.set(JSON.stringify([status, disposition]), { ticketId, client, status, disposition });
      byKey.set(key, outcomes);
    }
    const blocked = new Set(byKey.keys());
    const evidence = [];
    for (const outcomes of byKey.values()) if (outcomes.size === 1) evidence.push([...outcomes.values()][0]);
    return { blocked, evidence };
  }

  /** @param {unknown} tasks @param {unknown} peek */
  function projections(tasks, peek) {
    const { blocked, evidence } = terminalRows(tasks);
    const peekBy = new Map();
    for (const row of Array.isArray(peek) ? peek : [])
      if (isObj(row)) peekBy.set(keyOf(String(row.ticket ?? "?"), String(row.client ?? "?")), row);
    const taskBy = new Map();
    for (const row of Array.isArray(tasks) ? tasks : []) {
      if (!isObj(row)) continue;
      const status = String(row.status || "pending");
      const ticketId = String(row.ticket_id ?? "?");
      const client = String(row.client ?? "?");
      const key = keyOf(ticketId, client);
      if (blocked.has(key) || TERMINAL_STATUSES.has(status) || taskBy.has(key)) continue;
      taskBy.set(key, ticketFromTask(row, ticketId, client, status, peekBy.get(key)));
    }
    /** @type {Map<string, import("./cw-projection.mjs").Ticket>} */
    const rows = new Map(taskBy);
    for (const [key, row] of peekBy) if (!blocked.has(key) && !rows.has(key)) rows.set(key, ticketFromPeekOnly(row));
    /** @type {Map<string, BoardTicket>} */
    const boardRows = new Map(
      [...rows].map(([key, ticket]) => [
        key,
        {
          ...ticket,
          links: {
            stale: true,
            state: "unknown",
            current: rolePair(),
            historical: rolePair(),
            targets: rolePair(),
          },
        },
      ]),
    );
    return { rows: boardRows, blocked, evidence, peekBy, taskBy };
  }

  /** @param {SourceName} name @param {number} [at] */
  function sourceStale(name, at = now()) {
    const meta = sources[name];
    return !meta.ok || meta.dataAt === null || at - meta.dataAt >= maxAgeMs;
  }

  /** @param {number} at */
  function reconcile(at) {
    const uncertain =
      rosterState !== "paired" || sourceStale("tasks", at) || sourceStale("peek", at) || sourceStale("sessions", at);
    const sessions = Array.isArray(selected.sessions) ? selected.sessions : [];
    for (const [key, row] of members) {
      if (uncertain) {
        const prior = history.get(key) ?? rolePair();
        bindings.delete(key);
        row.links = {
          stale: true,
          state: prior.worker || prior.parent ? "stale" : "unknown",
          current: rolePair(),
          historical: prior,
          targets: rolePair(),
        };
        continue;
      }
      const found = resolveSessionLinks({
        ticketId: row.ticketId,
        client: row.client,
        peekRows: Array.isArray(selected.peek) ? selected.peek : [],
        sessions,
      });
      const current = found.current;
      /** @type {RolePair<LinkTarget>} */
      const targets = rolePair();
      const old = bindings.get(key) ?? rolePair();
      const next = rolePair();
      /** @type {Role[]} */
      const roles = ["worker", "parent"];
      for (const role of roles) {
        const raw = found.targets[role];
        if (!raw) continue;
        const signature = JSON.stringify(raw.binding);
        next[role] = old[role]?.signature === signature ? old[role].id : `${instanceId}:${++bindingCounter}`;
        targets[role] = { surfaceRef: raw.surfaceRef, expectedSessionId: raw.expectedSessionId, bindingId: next[role] };
      }
      if (next.worker || next.parent)
        bindings.set(key, {
          worker:
            next.worker && found.targets.worker
              ? { id: next.worker, signature: JSON.stringify(found.targets.worker.binding) }
              : null,
          parent:
            next.parent && found.targets.parent
              ? { id: next.parent, signature: JSON.stringify(found.targets.parent.binding) }
              : null,
        });
      else bindings.delete(key);
      history.set(key, {
        worker: current.worker ? { cwSessionId: current.worker.cwSessionId, label: current.worker.label } : null,
        parent: current.parent ? { cwSessionId: current.parent.cwSessionId, label: current.parent.label } : null,
      });
      row.links = { stale: false, state: found.state, current, historical: rolePair(), targets };
    }
  }

  /** @param {SourceName} name @param {Outcome} outcome @param {boolean} [adoptData] */
  function adoptSource(name, outcome, adoptData = true) {
    const meta = sources[name];
    meta.ok = outcome.ok;
    meta.attemptAt = outcome.attemptAt;
    meta.settledAt = outcome.settledAt;
    meta.okAt = outcome.okAt;
    meta.error = outcome.error;
    if (outcome.ok && adoptData) {
      selected[name] = outcome.data;
      meta.dataAt = outcome.settledAt;
    }
  }

  function commitRoster() {
    const taskResult = latest.tasks;
    const peekResult = latest.peek;
    if (!taskResult || !peekResult) return;
    const before = now();
    reconcile(before);
    const hadPair = hasPair;
    const freshPair = taskResult.outcome.ok && peekResult.outcome.ok;
    if (!hadPair && (taskResult.outcome.ok || peekResult.outcome.ok)) {
      selected.tasks = taskResult.outcome.ok ? taskResult.outcome.data : null;
      selected.peek = peekResult.outcome.ok ? peekResult.outcome.data : null;
    }
    adoptSource("tasks", taskResult.outcome, !hadPair || freshPair);
    adoptSource("peek", peekResult.outcome, !hadPair || freshPair);
    if (!hadPair && (taskResult.outcome.ok || peekResult.outcome.ok)) {
      sources.tasks.dataAt = taskResult.outcome.ok ? taskResult.outcome.settledAt : null;
      sources.peek.dataAt = peekResult.outcome.ok ? peekResult.outcome.settledAt : null;
    }
    consumed.tasks = taskResult.sequence;
    consumed.peek = peekResult.sequence;
    sequence += 1;
    publishedAt = now();
    if (hadPair && !freshPair) {
      rosterState = "retained";
    } else if (selected.tasks !== null && selected.peek !== null) {
      const built = projections(selected.tasks, selected.peek);
      members = built.rows;
      terminalEvidence = built.evidence;
      rosterState = "paired";
      hasPair = true;
      provisionalRows = new Map();
      provisionalSuppressed = new Set();
      for (const key of [...history.keys()]) if (!members.has(key)) history.delete(key);
      for (const key of [...bindings.keys()]) if (!members.has(key)) bindings.delete(key);
    } else {
      const source = taskResult.outcome.ok ? "tasks" : "peek";
      const data = selected[source];
      if (data !== null) {
        const incoming = source === "tasks" ? projections(data, null) : projections(null, data);
        const merged = new Map(provisionalRows);
        for (const key of incoming.blocked) {
          provisionalSuppressed.add(key);
          merged.delete(key);
        }
        for (const [key, row] of incoming.rows) {
          if (provisionalSuppressed.has(key)) continue;
          const old = merged.get(key);
          if (source === "peek" && old?.taskBacked) {
            merged.set(key, {
              ...old,
              live: row.live,
              ageMin: row.ageMin,
              idleMin: row.idleMin,
              recommend: row.recommend,
              reason: row.reason,
              prState: row.prState,
            });
          } else merged.set(key, { ...row, taskBacked: source === "tasks" || old?.taskBacked === true });
        }
        provisionalRows = merged;
        members = new Map([...merged].map(([key, row]) => [key, row]));
        if (taskResult.outcome.ok) terminalEvidence = incoming.evidence;
        else if (peekResult.outcome.ok) terminalEvidence = [];
        rosterState = "provisional";
      } else if (selected.tasks !== null || selected.peek !== null) {
        // A usable empty or terminal-only input is still a provisional
        // publication, and total failures must retain that uncertainty state.
        rosterState = "provisional";
      } else {
        rosterState = "empty";
      }
    }
    reconcile(now());
  }

  /** @param {SourceName} name @param {Outcome} outcome */
  function settle(name, outcome) {
    if (name === "tasks" || name === "peek") {
      latest[name] = { sequence: ++seq[name], outcome };
      if (latest.tasks && latest.peek && latest.tasks.sequence > consumed.tasks && latest.peek.sequence > consumed.peek)
        commitRoster();
    } else {
      reconcile(now());
      adoptSource(name, outcome);
      reconcile(now());
    }
  }

  /** @param {number} [at] */
  /** @param {number} [at] @returns {BoardSnapshot} */
  function snapshot(at = now()) {
    for (const name of names) sources[name].stale = sourceStale(name, at);
    reconcile(at);
    const rows = [...members.values()].map(({ taskBacked, session, surface, ...ticket }) => ticket);
    const status = selected.status;
    // Board client rows share the legacy gate projection from the current selected status.
    const legacy = status ? parseSnapshot({ status }).clients : [];
    const clients = buildView({ tickets: rows, clients: legacy });
    return {
      instanceId,
      sequence,
      roster: {
        state:
          rosterState === "paired" && sources.tasks.stale === false && sources.peek.stale === false
            ? "paired"
            : rosterState === "paired"
              ? "paired"
              : rosterState,
        publishedAt,
        stale: rosterState !== "paired" || sources.tasks.stale || sources.peek.stale,
      },
      maxAgeMs,
      sources: /** @type {Record<SourceName, SourceMeta>} */ (
        Object.fromEntries(names.map((name) => [name, { ...sources[name] }]))
      ),
      clients,
      terminalEvidence,
    };
  }

  return {
    settle,
    snapshot,
    get sequence() {
      return sequence;
    },
  };
}
