import { buildView, keyOf, parseSnapshot, ticketFromPeekOnly, ticketFromTask } from "./cw-projection.mjs";
import { resolveSessionLinks } from "./cw-session-links.mjs";
import { ROSTER_STATE, TERMINAL_STATUSES } from "./public/lib/kinds.js";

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
/** @typedef {{name: string, attention: import("./cw-projection.mjs").Attention, laneCap: boolean, tag: string | null, detail: string[], tickets: (Omit<import("./cw-projection.mjs").Ticket, "session" | "surface"> & {links: BoardLinks})[]}} BoardClientView */
/** @typedef {{instanceId: string, sequence: number, roster: {state: string, publishedAt: number | null, stale: boolean}, maxAgeMs: number, tickSeconds: number, sources: Record<SourceName, SourceMeta>, latestSettlements: {tasks: {ok:boolean,attemptAt:number,settledAt:number,error:string|null}|null,peek:{ok:boolean,attemptAt:number,settledAt:number,error:string|null}|null}, clients: BoardClientView[], terminalEvidence: {ticketId: string, client: string, status: string, disposition: string | null}[]}} BoardSnapshot */
/** @param {unknown} value @returns {value is JsonObject} */
const isObj = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
/** @template T @returns {RolePair<T>} */
const rolePair = () => ({ worker: null, parent: null });
const uuid = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;

/** Stateful publication model for the additive /api/cw board projection. */
/** @param {{now: () => number, intervalMs: number, tickSeconds?: number}} deps */
export function createBoard({ now, intervalMs, tickSeconds = 30 }) {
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
  /** @type {(typeof ROSTER_STATE)[keyof typeof ROSTER_STATE]} */
  let rosterState = ROSTER_STATE.EMPTY;
  let hasPair = false;
  /** @type {{ticketId: string, client: string, status: string, disposition: string | null}[]} */
  let terminalEvidence = [];
  /** @type {Set<string>} */
  let provisionalSuppressed = new Set();
  /** @type {Map<string, BoardTicket>} */
  let members = new Map();
  /** @type {Map<string, RolePair<HistoricalIdentity>>} */
  const history = new Map();
  /** @type {Map<string, RolePair<Binding>>} */
  const bindings = new Map();
  let bindingCounter = 0;
  let reconciledFresh = false;

  /** @param {unknown} tasks */
  function terminalRows(tasks) {
    const byKey = new Map();
    for (const row of Array.isArray(tasks) ? tasks : []) {
      if (!isObj(row)) continue;
      const status = String(row.status || "pending");
      if (!TERMINAL_STATUSES.includes(status)) continue;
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
      if (blocked.has(key) || TERMINAL_STATUSES.includes(status) || taskBy.has(key)) continue;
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

  /** @param {SourceMeta} meta @param {number} at */
  function sourceStale(meta, at) {
    return !meta.ok || meta.dataAt === null || at - meta.dataAt >= maxAgeMs;
  }

  /** @param {number} at */
  const rosterFresh = (at) =>
    rosterState === ROSTER_STATE.PAIRED && !sourceStale(sources.tasks, at) && !sourceStale(sources.peek, at);
  /** @param {number} at */
  const linksFresh = (at) => rosterFresh(at) && !sourceStale(sources.sessions, at);

  /**
   * @param {Map<string, BoardTicket>} rows
   * @param {unknown} peek
   * @param {unknown} sessions
   * @param {boolean} fresh
   * @param {boolean} reuseBindings
   */
  function reconcile(rows, peek, sessions, fresh, reuseBindings) {
    if (!fresh) {
      bindings.clear();
      for (const [key, row] of rows) {
        const prior = history.get(key) ?? rolePair();
        row.links = {
          stale: true,
          state: prior.worker || prior.parent ? "stale" : "unknown",
          current: rolePair(),
          historical: prior,
          targets: rolePair(),
        };
      }
      reconciledFresh = false;
      return;
    }

    // Prepare every join before changing published links, history, or bindings.
    let nextCounter = bindingCounter;
    const updates = [...rows].map(([key, row]) => {
      const found = resolveSessionLinks({
        ticketId: row.ticketId,
        client: row.client,
        peekRows: Array.isArray(peek) ? peek : [],
        sessions: Array.isArray(sessions) ? sessions : [],
      });
      const current = found.current;
      /** @type {RolePair<LinkTarget>} */
      const targets = rolePair();
      const old = reuseBindings ? bindings.get(key) : undefined;
      /** @type {RolePair<Binding>} */
      const next = rolePair();
      /** @type {Role[]} */
      const roles = ["worker", "parent"];
      for (const role of roles) {
        const raw = found.targets[role];
        if (!raw) continue;
        const signature = JSON.stringify(raw.binding);
        const bindingId = old?.[role]?.signature === signature ? old[role].id : `${instanceId}:${++nextCounter}`;
        next[role] = { id: bindingId, signature };
        targets[role] = { surfaceRef: raw.surfaceRef, expectedSessionId: raw.expectedSessionId, bindingId };
      }
      return { key, row, next, current, state: found.state, targets };
    });
    bindingCounter = nextCounter;
    for (const { key, row, next, current, state, targets } of updates) {
      if (next.worker || next.parent) bindings.set(key, next);
      else bindings.delete(key);
      history.set(key, {
        worker: current.worker ? { cwSessionId: current.worker.cwSessionId, label: current.worker.label } : null,
        parent: current.parent ? { cwSessionId: current.parent.cwSessionId, label: current.parent.label } : null,
      });
      row.links = { stale: false, state, current, historical: rolePair(), targets };
    }
    reconciledFresh = true;
  }

  /** @param {Outcome} outcome @param {number | null} dataAt @returns {SourceMeta} */
  function sourceMeta({ ok, attemptAt, settledAt, okAt, error }, dataAt) {
    return { ok, attemptAt, settledAt, okAt, dataAt, stale: true, error };
  }

  function commitRoster() {
    const taskResult = latest.tasks;
    const peekResult = latest.peek;
    if (!taskResult || !peekResult) return;
    const at = now();
    const tasks = taskResult.outcome;
    const peek = peekResult.outcome;
    const complete = tasks.ok && peek.ok;
    const partial = !hasPair && tasks.ok !== peek.ok;
    const replace = complete || partial;
    const nextTasks = replace ? (tasks.ok ? tasks.data : null) : selected.tasks;
    const nextPeek = replace ? (peek.ok ? peek.data : null) : selected.peek;
    const taskMeta = sourceMeta(tasks, replace ? (tasks.ok ? tasks.settledAt : null) : sources.tasks.dataAt);
    const peekMeta = sourceMeta(peek, replace ? (peek.ok ? peek.settledAt : null) : sources.peek.dataAt);
    let rows = members;
    let evidence = terminalEvidence;
    let suppressed = provisionalSuppressed;
    if (complete) {
      const built = projections(nextTasks, nextPeek);
      rows = built.rows;
      evidence = built.evidence;
      suppressed = new Set();
    } else if (partial) {
      const incoming = projections(nextTasks, nextPeek);
      rows = new Map(members);
      suppressed = new Set(provisionalSuppressed);
      for (const key of incoming.blocked) {
        suppressed.add(key);
        rows.delete(key);
      }
      for (const [key, row] of incoming.rows) {
        if (suppressed.has(key)) continue;
        const old = rows.get(key);
        if (peek.ok && old?.taskBacked) {
          rows.set(key, {
            ...old,
            live: row.live,
            ageMin: row.ageMin,
            idleMin: row.idleMin,
            recommend: row.recommend,
            reason: row.reason,
            prState: row.prState,
          });
        } else rows.set(key, { ...row, taskBacked: tasks.ok });
      }
      evidence = incoming.evidence;
    }

    const fresh = complete && ![taskMeta, peekMeta, sources.sessions].some((meta) => sourceStale(meta, at));
    reconcile(rows, nextPeek, selected.sessions, fresh, linksFresh(at));
    if (complete) {
      for (const key of history.keys()) if (!rows.has(key)) history.delete(key);
      for (const key of bindings.keys()) if (!rows.has(key)) bindings.delete(key);
    }
    selected.tasks = nextTasks;
    selected.peek = nextPeek;
    sources.tasks = taskMeta;
    sources.peek = peekMeta;
    members = rows;
    terminalEvidence = evidence;
    provisionalSuppressed = suppressed;
    rosterState = complete
      ? ROSTER_STATE.PAIRED
      : hasPair
        ? ROSTER_STATE.RETAINED
        : partial
          ? ROSTER_STATE.PROVISIONAL
          : rosterState;
    hasPair ||= complete;
    consumed.tasks = taskResult.sequence;
    consumed.peek = peekResult.sequence;
    sequence += 1;
    publishedAt = at;
  }

  /** @param {SourceName} name @param {Outcome} outcome */
  function settle(name, outcome) {
    if (name === "tasks" || name === "peek") {
      latest[name] = { sequence: ++seq[name], outcome };
      if (latest.tasks && latest.peek && latest.tasks.sequence > consumed.tasks && latest.peek.sequence > consumed.peek)
        commitRoster();
      return;
    }
    const meta = sourceMeta(outcome, outcome.ok ? outcome.settledAt : sources[name].dataAt);
    const data = outcome.ok ? outcome.data : selected[name];
    if (name === "sessions") {
      const at = now();
      const fresh = rosterFresh(at) && !sourceStale(meta, at);
      reconcile(members, selected.peek, data, fresh, linksFresh(at));
    }
    selected[name] = data;
    sources[name] = meta;
  }

  /** @param {number} [at] */
  /** @param {number} [at] @returns {BoardSnapshot} */
  function snapshot(at = now()) {
    for (const name of names) sources[name].stale = sourceStale(sources[name], at);
    const fresh = linksFresh(at);
    // A clock rollback can make the committed inputs fresh again after expiry.
    if (fresh !== reconciledFresh) reconcile(members, selected.peek, selected.sessions, fresh, false);
    const rows = [...members.values()].map(({ taskBacked, session, surface, ...ticket }) => ticket);
    const status = selected.status;
    // Board client rows share the legacy gate projection from the current selected status.
    const legacy = status ? parseSnapshot({ status }).clients : [];
    const clients = buildView({ tickets: rows, clients: legacy }, { board: true });
    const latestSettlements = {
      tasks: latest.tasks
        ? {
            ok: latest.tasks.outcome.ok,
            attemptAt: latest.tasks.outcome.attemptAt,
            settledAt: latest.tasks.outcome.settledAt,
            error: latest.tasks.outcome.error,
          }
        : null,
      peek: latest.peek
        ? {
            ok: latest.peek.outcome.ok,
            attemptAt: latest.peek.outcome.attemptAt,
            settledAt: latest.peek.outcome.settledAt,
            error: latest.peek.outcome.error,
          }
        : null,
    };
    return {
      instanceId,
      sequence,
      roster: {
        state: rosterState,
        publishedAt,
        stale: rosterState !== ROSTER_STATE.PAIRED || sources.tasks.stale || sources.peek.stale,
      },
      maxAgeMs,
      tickSeconds,
      sources: /** @type {Record<SourceName, SourceMeta>} */ (
        Object.fromEntries(names.map((name) => [name, { ...sources[name] }]))
      ),
      latestSettlements,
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
