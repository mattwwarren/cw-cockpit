// cw enrichment feed: ticket / stage / lane / PR state and client attention.
//
// Port of the read-side contract in agentic-dev-squad (source.py, attention.py):
// three read-only cw `--json` commands, joined on (ticket_id, client).
//
//   cw dev-queue tasks --json   roster: status, stage, lane, attempts
//   cw queue peek --json        live enrichment for RUNNING tickets
//   cw dev-queue status --json  per-client gates and attention counts
//   cw session list --json      cw session id -> surface_ref (== `claude agents` id)
//
// Never call `cw list` / `cw status` here: they run a full reconcile().
// Each cw call is a fresh Python process (~0.4-0.7s), so polling is demand
// driven and shared: nothing runs unless something asks, and N viewers cost
// one process per source per interval.

import { createBoard } from "./cw-board.mjs";
import { buildView, intOrNull, parseSnapshot } from "./cw-projection.mjs";
import { errMessage, isJsonObject } from "./errors.mjs";

export {
  attentionOf,
  buildView,
  detailLines,
  intOrNull,
  LANE_CAP_SKIP_REASON,
  parseSnapshot,
  shortTag,
} from "./cw-projection.mjs";

/** @typedef {"tasks" | "peek" | "status" | "sessions"} SourceName */
/** @typedef {ReturnType<typeof parseSnapshot>} ParsedView */
/** @typedef {import("./cw-projection.mjs").ClientView} ClientView */
/** @typedef {{version: number, view: ClientView[]}} ViewMemo */
/** @typedef {{data: unknown, okAt: number | null, attemptAt: number, error: string | null, inflight: Promise<void> | null}} SourceState */

/** @type {Record<SourceName, {args: string[]}>} */
const SOURCES = {
  tasks: { args: ["dev-queue", "tasks", "--json"] },
  peek: { args: ["queue", "peek", "--json"] },
  status: { args: ["dev-queue", "status", "--json"] },
  sessions: { args: ["session", "list", "--json"] },
};

/** @param {unknown} value */
const usableKey = (value) =>
  (typeof value === "string" && value.trim().length > 0 && !value.includes("\u0000")) ||
  (typeof value === "number" && Number.isSafeInteger(value));

/**
 * @param {SourceName} name
 * @param {unknown} value
 */
function sourceIssue(name, value) {
  if (name === "tasks" || name === "peek") {
    const idField = name === "tasks" ? "ticket_id" : "ticket";
    if (!Array.isArray(value)) return `cw ${name}: expected array`;
    for (const [index, row] of value.entries()) {
      const path = `cw ${name}[${index}]`;
      if (!isJsonObject(row)) return `${path}: expected object`;
      if (!usableKey(row[idField])) return `${path}.${idField}: invalid ticket identity`;
      if (typeof row.client !== "string" || !row.client.trim() || row.client.includes("\u0000"))
        return `${path}.client: invalid client name`;
      if (name === "tasks" && row.status != null && (typeof row.status !== "string" || !row.status.trim()))
        return `${path}.status: expected nonempty string`;
    }
    return null;
  }
  if (name === "status") {
    if (!isJsonObject(value)) return "cw status: expected object map";
    for (const [key, row] of Object.entries(value)) {
      const path = `cw status.${JSON.stringify(key)}`;
      if (!key.trim() || !isJsonObject(row)) return `${path}: invalid client row`;
      for (const field of ["skip_reason", "blocked_branch", "freshness_detail"])
        if (row[field] != null && typeof row[field] !== "string") return `${path}.${field}: expected string`;
      for (const field of ["pending", "needs_attn"])
        if (row[field] != null && intOrNull(row[field]) === null) return `${path}.${field}: invalid count`;
    }
    return null;
  }
  if (name === "sessions" && !Array.isArray(value)) return "cw sessions: expected array";
  return null;
}

// Sources store only valid data, so a non-array is the not-yet-fetched null.
/**
 * @param {unknown} data
 * @returns {unknown[]}
 */
const arrayOrEmpty = (data) => (Array.isArray(data) ? data : []);

// Demand-driven shared cache: get() returns cached data and starts one refresh
// per stale source; failures retain the last good data and appear in `sources`.
/**
 * @param {object} deps
 * @param {(args: string[]) => Promise<unknown>} deps.run
 * @param {() => number} [deps.now]
 * @param {number} [deps.intervalMs]
 * @param {number} [deps.tickSeconds]
 */
export function createFeed({ run, now = Date.now, intervalMs = 20_000, tickSeconds = 30 }) {
  /** @returns {SourceState} */
  const freshState = () => ({ data: null, okAt: null, attemptAt: -Infinity, error: null, inflight: null });
  // Key order is load-bearing: snapshot() ages the first two (the ticket sources).
  /** @type {Record<SourceName, SourceState>} */
  const state = { tasks: freshState(), peek: freshState(), status: freshState(), sessions: freshState() };
  const board = createBoard({ now, intervalMs, tickSeconds });
  const sourceNames = /** @type {const} */ (["tasks", "peek", "status", "sessions"]);
  /** @type {Set<"tasks"|"peek">} */ const rosterStarted = new Set();
  /** @type {Set<(name:"tasks"|"peek")=>void>} */
  const rosterObservers = new Set();
  let version = 0;
  /** @type {ViewMemo} */
  let memo = { version: -1, view: [] };

  /**
   * @param {SourceName} name
   * @returns {Promise<void>}
   */
  function refresh(name) {
    const s = state[name];
    if (s.inflight) return s.inflight;
    const attemptAt = now();
    s.attemptAt = attemptAt;
    s.inflight = Promise.resolve()
      .then(async () => {
        let data = null;
        let error = null;
        try {
          data = await run(SOURCES[name].args);
          const issue = sourceIssue(name, data);
          if (issue) throw new Error(issue);
        } catch (err) {
          error = errMessage(err).slice(0, 300);
        }
        const settledAt = now();
        const ok = error === null;
        s.error = error;
        if (ok) {
          s.data = data;
          s.okAt = settledAt;
          version += 1;
        }
        try {
          board.settle(name, { ok, data: ok ? data : null, attemptAt, settledAt, okAt: s.okAt, error });
        } finally {
          if (name === "tasks" || name === "peek") {
            for (const observer of rosterObservers) {
              try {
                observer(name);
              } catch {
                // Observers cannot change a feed result.
              }
            }
          }
        }
      })
      .finally(() => {
        s.inflight = null;
        if (
          (name === "tasks" || name === "peek") &&
          rosterStarted.size === 2 &&
          !state.tasks.inflight &&
          !state.peek.inflight
        )
          rosterStarted.clear();
      });
    // Default reads don't await refreshes. Report projection errors once while
    // still letting callers that await a completion handle see its rejection.
    void s.inflight.catch((err) => console.error(`cw board publication failed for ${name}`, err));
    return s.inflight;
  }

  function refreshDue() {
    /** @type {Partial<Record<SourceName, Promise<void>>>} */
    const handles = {};
    for (const name of sourceNames) {
      const s = state[name];
      const roster = name === "tasks" || name === "peek";
      // Either leg can settle early, but it cannot start again until its partner
      // settles. Preserve the per-source deadlines and waited read handles.
      if (!s.inflight && (!roster || !rosterStarted.has(name)) && now() - s.attemptAt >= intervalMs) {
        if (roster) rosterStarted.add(name);
        refresh(name);
      }
      if (s.inflight) handles[name] = s.inflight;
    }
    return handles;
  }

  /** @returns {{ready: boolean, stale: boolean, clientNamesStale: boolean, generatedAt: string, sources: Record<SourceName, {ok: boolean, okAt: number | null, error: string | null}>, clients: ClientView[], clientNames: string[]}} */
  function railSnapshot(t = now()) {
    const sources = Object.fromEntries(
      Object.entries(state).map(([name, s]) => [
        name,
        { ok: s.error === null && s.okAt !== null, okAt: s.okAt, error: s.error },
      ]),
    );
    // Only "both ticket sources down" is an outage; either alone degrades.
    const ticketSourcesUp = state.tasks.okAt !== null || state.peek.okAt !== null;
    if (memo.version !== version) {
      memo = {
        version,
        view: buildView(
          parseSnapshot({
            tasks: arrayOrEmpty(state.tasks.data),
            peek: arrayOrEmpty(state.peek.data),
            status: state.status.data ?? {},
            sessions: arrayOrEmpty(state.sessions.data),
          }),
        ),
      };
    }
    const ages = Object.values(state).map((s) => (s.okAt === null ? Infinity : t - s.okAt));
    const clientNames = Object.keys(isJsonObject(state.status.data) ? state.status.data : {}).sort();
    return {
      ready: ticketSourcesUp,
      stale: !ticketSourcesUp || Math.max(...ages.slice(0, 2)) > intervalMs * 3,
      clientNamesStale:
        state.status.okAt === null || state.status.error !== null || t - state.status.okAt > intervalMs * 3,
      generatedAt: new Date(t).toISOString(),
      sources: /** @type {Record<SourceName, {ok: boolean, okAt: number | null, error: string | null}>} */ (sources),
      clients: memo.view,
      clientNames,
    };
  }

  function snapshot() {
    const t = now();
    return { ...railSnapshot(t), board: board.snapshot(t) };
  }

  /**
   * @template T
   * @param {() => T} project
   * @param {{wait?: boolean}} [opts]
   */
  async function read(project, { wait = false } = {}) {
    const handles = refreshDue();
    if (wait) await Promise.all(Object.values(handles));
    return project();
  }

  return {
    refreshDue,
    snapshot,
    /** @param {(name:"tasks"|"peek")=>void} observer */
    onRosterSettlement(observer) {
      rosterObservers.add(observer);
      return () => {
        rosterObservers.delete(observer);
      };
    },
    // wait=true resolves after in-flight refreshes settle (tests, smoke).
    /**
     * @param {{ wait?: boolean }} [opts]
     */
    get(opts) {
      return read(snapshot, opts);
    },
    /** @param {{wait?: boolean}} [opts] */
    getRail(opts) {
      return read(railSnapshot, opts);
    },
  };
}
