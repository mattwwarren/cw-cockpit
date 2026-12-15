import { isJsonObject } from "./errors.mjs";

/**
 * @typedef {"harden" | "plan" | "impl" | "review" | "finalize"} Stage
 * @typedef {"WAIT" | "PEEK" | "STOP"} Recommend
 * @typedef {"blocked" | "needs_you" | "fine"} Attention
 * @typedef {"tasks" | "peek" | "status" | "sessions"} SourceName
 * @typedef {Record<string, unknown>} JsonObject  An untrusted cw JSON object: every field is `unknown` until read.
 */

/**
 * One active ticket, joined from the tasks roster and the live peek.
 * @typedef {object} Ticket
 * @property {string} ticketId
 * @property {string} client
 * @property {string} status
 * @property {Stage | null} stage
 * @property {Stage | null} stageHighWater
 * @property {number | null} attempts
 * @property {string | null} lane
 * @property {string | null} session
 * @property {boolean} live
 * @property {number | null} ageMin
 * @property {number} idleMin
 * @property {Recommend} recommend
 * @property {string} reason
 * @property {string | null} prState
 * @property {string | null} [surface]  Claude daemon short id; set once sessions are joined.
 */

/**
 * Per-client gate state from `cw dev-queue status`. The gate fields are passed
 * through as cw sent them, so they stay `unknown`.
 * @typedef {object} ClientStatus
 * @property {string} name
 * @property {number | null} pending
 * @property {number} needsAttn
 * @property {unknown} skipReason
 * @property {unknown} blockedBranch
 * @property {unknown} freshnessDetail
 */

/**
 * @typedef {object} ClientView
 * @property {string} name
 * @property {Attention} attention
 * @property {boolean} laneCap
 * @property {string | null} tag
 * @property {string[]} detail
 * @property {Ticket[]} tickets
 */

/**
 * The four cw payloads, as parsed JSON. Elements are narrowed before use.
 * @typedef {object} Payloads
 * @property {unknown[]} [tasks]
 * @property {unknown[]} [peek]
 * @property {unknown} [status]
 * @property {unknown[]} [sessions]
 */

/**
 * @typedef {object} Source
 * @property {string[]} args
 * @property {(payload: unknown) => boolean} valid
 */

/**
 * @typedef {object} SourceState
 * @property {unknown} data
 * @property {number | null} okAt
 * @property {number} attemptAt
 * @property {string | null} error
 * @property {Promise<void> | null} inflight
 */

/** @type {Stage[]} */
export const STAGES = ["harden", "plan", "impl", "review", "finalize"];
/** @type {Set<string>} */
const RECOMMENDS = new Set(["WAIT", "PEEK", "STOP"]);
/** @type {Set<string>} */
export const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
// skip_reason values meaning "nothing to do", not "I refuse to dispatch". A
// whitelist, not a blacklist: an unrecognised reason must read as blocked.
/** @type {Set<unknown>} */
const BENIGN_SKIP_REASONS = new Set(["no_pending"]);
export const LANE_CAP_SKIP_REASON = "lane_cap_blocked";
const TAG_MAX_CHARS = 14;

/**
 * @param {unknown} raw
 * @returns {raw is Stage}
 */
const isStage = (raw) => typeof raw === "string" && STAGES.some((stage) => stage === raw);

/**
 * @param {unknown} raw
 * @returns {raw is Recommend}
 */
const isRecommend = (raw) => typeof raw === "string" && RECOMMENDS.has(raw);

/**
 * @param {unknown} raw
 * @returns {Stage | null}
 */
const stageOf = (raw) => (isStage(raw) ? raw : null);

/**
 * @param {unknown} raw
 * @returns {Recommend}
 */
const recommendOf = (raw) => (isRecommend(raw) ? raw : "WAIT");

/** @param {unknown} raw */
const numOr0 = (raw) => (typeof raw === "number" && Number.isFinite(raw) ? raw : 0);

/**
 * @param {unknown} raw
 * @returns {string | null}
 */
const strOrNull = (raw) => (raw === null || raw === undefined ? null : String(raw));

// Preserves absent-vs-zero; a malformed value and an absent one both read null.
// `true`/`false` are not 1/0.
/**
 * @param {unknown} raw
 * @returns {number | null}
 */
export function intOrNull(raw) {
  if (typeof raw === "boolean") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.trunc(raw) : null;
  if (typeof raw === "string" && /^\s*[+-]?\d+\s*$/.test(raw)) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * @param {string} ticketId
 * @param {string} client
 */
export const keyOf = (ticketId, client) => `${client}\u0000${ticketId}`;

/**
 * @param {JsonObject} row
 * @param {string} ticketId
 * @param {string} client
 * @param {string} status
 * @param {JsonObject | undefined} peekRow
 * @returns {Ticket}
 */
export function ticketFromTask(row, ticketId, client, status, peekRow) {
  return {
    ticketId,
    client,
    status,
    stage: stageOf(row.stage),
    stageHighWater: stageOf(row.stage_high_water),
    attempts: intOrNull(row.attempts),
    lane: strOrNull(row.lane),
    // peek's session is the live one; the task's session_id may be a past one.
    session: strOrNull(peekRow?.session ?? row.session_id),
    live: Boolean(peekRow),
    ageMin: peekRow && typeof peekRow.age_min === "number" && Number.isFinite(peekRow.age_min) ? peekRow.age_min : null,
    idleMin: peekRow ? numOr0(peekRow.idle_min) : 0,
    recommend: peekRow ? recommendOf(peekRow.recommend) : "WAIT",
    reason: peekRow ? String(peekRow.reason ?? "") : "",
    // peek carries the flat string; the tasks row carries a whole object here.
    prState: peekRow ? strOrNull(peekRow.pr_state) : null,
  };
}

/**
 * @param {JsonObject} row
 * @returns {Ticket}
 */
export function ticketFromPeekOnly(row) {
  return {
    ticketId: String(row.ticket ?? "?"),
    client: String(row.client ?? "?"),
    status: "running",
    // peek's `stage` is scraped from the last sentinel and is null for most
    // sessions; `pipeline_stage` is the queue-side value on newer cw.
    stage: stageOf(row.pipeline_stage) ?? stageOf(row.stage),
    stageHighWater: stageOf(row.stage_high_water),
    attempts: intOrNull(row.attempts),
    lane: null,
    session: strOrNull(row.session),
    live: true,
    ageMin: typeof row.age_min === "number" && Number.isFinite(row.age_min) ? row.age_min : null,
    idleMin: numOr0(row.idle_min),
    recommend: recommendOf(row.recommend),
    reason: String(row.reason ?? ""),
    prState: strOrNull(row.pr_state),
  };
}

/**
 * @param {string} name
 * @param {JsonObject} row
 * @returns {ClientStatus}
 */
function clientFromStatus(name, row) {
  return {
    name,
    pending: intOrNull(row.pending), // absent stays null: never invent "zero pending"
    needsAttn: intOrNull(row.needs_attn) ?? 0,
    skipReason: row.skip_reason ?? null,
    blockedBranch: row.blocked_branch ?? null,
    freshnessDetail: row.freshness_detail ?? null,
  };
}

/**
 * @param {[string, unknown]} entry
 * @returns {entry is [string, JsonObject]}
 */
const isObjEntry = (entry) => isJsonObject(entry[1]);

// Pure projection reads only needed keys; new cw fields are ignored.
/**
 * @param {Payloads} [payloads]
 * @returns {{ tickets: Ticket[], clients: ClientStatus[] }}
 */
export function parseSnapshot({ tasks = [], peek = [], status = {}, sessions = [] } = {}) {
  // cw's own session id -> the Claude daemon's short id (what `claude agents`
  // and `claude attach` use). The two are different ids; surface_ref bridges
  // them and is null for a session cw never got a daemon surface for.
  /** @type {Map<string, string | null>} */
  const surfaceBy = new Map();
  for (const row of sessions) {
    if (isJsonObject(row) && row.id != null) surfaceBy.set(String(row.id), strOrNull(row.surface_ref));
  }
  /** @type {Map<string, JsonObject>} */
  const peekBy = new Map();
  for (const row of peek) {
    if (isJsonObject(row)) peekBy.set(keyOf(String(row.ticket ?? "?"), String(row.client ?? "?")), row);
  }
  /** @type {Ticket[]} */
  const tickets = [];
  /** @type {Set<string>} */
  const seen = new Set();
  for (const row of tasks) {
    if (!isJsonObject(row)) continue;
    const ticketId = String(row.ticket_id ?? "?");
    const client = String(row.client ?? "?");
    const key = keyOf(ticketId, client);
    // Stamp before the terminal check: cw may still be tearing a session down
    // after the queue recorded the ticket terminal, and without this the
    // peek-only pass below would resurrect it.
    seen.add(key);
    const rowStatus = String(row.status || "pending");
    if (TERMINAL_STATUSES.has(rowStatus)) continue;
    const ticket = ticketFromTask(row, ticketId, client, rowStatus, peekBy.get(key));
    tickets.push({ ...ticket, attempts: ticket.attempts ?? 0, ageMin: ticket.ageMin ?? 0 });
  }
  for (const [key, row] of peekBy) {
    if (!seen.has(key)) {
      const ticket = ticketFromPeekOnly(row);
      tickets.push({ ...ticket, attempts: ticket.attempts ?? 0, ageMin: ticket.ageMin ?? 0 });
    }
  }
  for (const t of tickets) t.surface = t.session === null ? null : (surfaceBy.get(t.session) ?? null);
  const clients = isJsonObject(status)
    ? Object.entries(status)
        .filter(isObjEntry)
        .map(([name, row]) => clientFromStatus(name, row))
    : [];
  return { tickets, clients };
}

/**
 * @param {ClientStatus} client
 * @returns {string | null}
 */
function gateReason(client) {
  const reason = client.skipReason;
  if (reason === null || reason === undefined || BENIGN_SKIP_REASONS.has(reason)) return null;
  return String(reason);
}

// BLOCKED > NEEDS_YOU > FINE. A client with no tickets passes [] -- the
// blocked-and-silent case, not a special path.
/**
 * @param {ClientStatus | null | undefined} client
 * @param {Pick<Ticket, "recommend">[]} tickets
 * @returns {Attention}
 */
export function attentionOf(client, tickets) {
  if (client) {
    if (client.blockedBranch !== null || gateReason(client) !== null) return "blocked";
    if (client.needsAttn > 0) return "needs_you";
  }
  if (tickets.some((t) => t.recommend === "STOP" || t.recommend === "PEEK")) return "needs_you";
  return "fine";
}

/**
 * @param {ClientStatus | null | undefined} client
 * @returns {string | null}
 */
export function shortTag(client) {
  if (!client) return null;
  if (client.blockedBranch !== null) return "BLOCKED";
  const reason = gateReason(client);
  if (reason !== null) return reason.slice(0, TAG_MAX_CHARS);
  if (client.needsAttn > 0) return "NEEDS YOU";
  return null;
}

/**
 * @param {ClientStatus | null | undefined} client
 * @returns {string[]}
 */
export function detailLines(client) {
  if (!client) return [];
  /** @type {string[]} */
  const lines = [];
  if (client.blockedBranch !== null) lines.push(`blocked branch: ${client.blockedBranch}`);
  const reason = gateReason(client);
  if (reason !== null) lines.push(`skip: ${reason}`);
  if (client.freshnessDetail !== null) lines.push(`why: ${client.freshnessDetail}`);
  if (client.needsAttn > 0) lines.push(`needs attention: ${client.needsAttn}`);
  return lines;
}

/** @type {Record<Attention, number>} */
const ATTENTION_RANK = { blocked: 0, needs_you: 1, fine: 2 };

// The clients that earn a row: every one with an active ticket, plus every one
// that is notable. Tracks come from clients, not tickets, so a client cw
// refuses to dispatch for (no session, no ticket) is still on the board.
/**
 * @template {Pick<Ticket, "ticketId" | "client" | "recommend">} T
 * @param {{ tickets: T[], clients: ClientStatus[] }} parsed
 * @param {{board?: boolean}} [options]
 * @returns {{name: string, attention: Attention, laneCap: boolean, tag: string | null, detail: string[], tickets: T[]}[]}
 */
export function buildView({ tickets, clients }, { board = false } = {}) {
  /** @type {Map<string, typeof tickets>} */
  const byClient = new Map();
  for (const t of tickets) {
    let group = byClient.get(t.client);
    if (!group) {
      group = [];
      byClient.set(t.client, group);
    }
    group.push(t);
  }
  const clientRows = new Map(clients.map((c) => [c.name, c]));
  const names = new Set(byClient.keys());
  for (const c of clients) {
    const attention = board ? attentionOf(c, []) : attentionOf(c, byClient.get(c.name) ?? []);
    if (
      attention !== "fine" ||
      (board && (c.skipReason === LANE_CAP_SKIP_REASON || shortTag(c) !== null || detailLines(c).length > 0))
    )
      names.add(c.name);
  }
  return [...names]
    .map((name) => {
      const client = clientRows.get(name) ?? null;
      const rows = byClient.get(name) ?? [];
      return {
        name,
        attention: board ? attentionOf(client, []) : attentionOf(client, rows),
        laneCap: client?.skipReason === LANE_CAP_SKIP_REASON,
        tag: board ? shortTag(client) : rows.length ? null : shortTag(client),
        detail: detailLines(client),
        tickets: rows,
      };
    })
    .sort((a, b) => ATTENTION_RANK[a.attention] - ATTENTION_RANK[b.attention] || a.name.localeCompare(b.name));
}
