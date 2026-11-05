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

export const STAGES = ["harden", "plan", "impl", "review", "finalize"];
const RECOMMENDS = new Set(["WAIT", "PEEK", "STOP"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "cancelled"]);
// skip_reason values meaning "nothing to do", not "I refuse to dispatch". A
// whitelist, not a blacklist: an unrecognised reason must read as blocked.
const BENIGN_SKIP_REASONS = new Set(["no_pending"]);
export const LANE_CAP_SKIP_REASON = "lane_cap_blocked";
const TAG_MAX_CHARS = 14;

const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const stageOf = (raw) => (typeof raw === "string" && STAGES.includes(raw) ? raw : null);
const recommendOf = (raw) => (typeof raw === "string" && RECOMMENDS.has(raw) ? raw : "WAIT");
const numOr0 = (raw) => (typeof raw === "number" && Number.isFinite(raw) ? raw : 0);
const strOrNull = (raw) => (raw === null || raw === undefined ? null : String(raw));

// Preserves absent-vs-zero; a malformed value and an absent one both read null.
// `true`/`false` are not 1/0.
export function intOrNull(raw) {
  if (typeof raw === "boolean") return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? Math.trunc(raw) : null;
  if (typeof raw === "string" && /^\s*[+-]?\d+\s*$/.test(raw)) return Number.parseInt(raw, 10);
  return null;
}

const keyOf = (ticketId, client) => `${client}\u0000${ticketId}`;

function ticketFromTask(row, ticketId, client, status, peekRow) {
  return {
    ticketId,
    client,
    status,
    stage: stageOf(row.stage),
    stageHighWater: stageOf(row.stage_high_water),
    attempts: intOrNull(row.attempts) ?? 0,
    lane: strOrNull(row.lane),
    // peek's session is the live one; the task's session_id may be a past one.
    session: strOrNull(peekRow?.session ?? row.session_id),
    live: Boolean(peekRow),
    ageMin: peekRow ? numOr0(peekRow.age_min) : 0,
    idleMin: peekRow ? numOr0(peekRow.idle_min) : 0,
    recommend: peekRow ? recommendOf(peekRow.recommend) : "WAIT",
    reason: peekRow ? String(peekRow.reason ?? "") : "",
    // peek carries the flat string; the tasks row carries a whole object here.
    prState: peekRow ? strOrNull(peekRow.pr_state) : null,
  };
}

function ticketFromPeekOnly(row) {
  return {
    ticketId: String(row.ticket ?? "?"),
    client: String(row.client ?? "?"),
    status: "running",
    // peek's `stage` is scraped from the last sentinel and is null for most
    // sessions; `pipeline_stage` is the queue-side value on newer cw.
    stage: stageOf(row.pipeline_stage) ?? stageOf(row.stage),
    stageHighWater: stageOf(row.stage_high_water),
    attempts: intOrNull(row.attempts) ?? 0,
    lane: null,
    session: strOrNull(row.session),
    live: true,
    ageMin: numOr0(row.age_min),
    idleMin: numOr0(row.idle_min),
    recommend: recommendOf(row.recommend),
    reason: String(row.reason ?? ""),
    prState: strOrNull(row.pr_state),
  };
}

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

// Pure projection from the three payloads. Reads only the keys it needs, so
// fields cw grows later are ignored rather than rejected.
export function parseSnapshot({ tasks = [], peek = [], status = {}, sessions = [] } = {}) {
  // cw's own session id -> the Claude daemon's short id (what `claude agents`
  // and `claude attach` use). The two are different ids; surface_ref bridges
  // them and is null for a session cw never got a daemon surface for.
  const surfaceBy = new Map();
  for (const row of sessions) {
    if (isObj(row) && row.id != null) surfaceBy.set(String(row.id), strOrNull(row.surface_ref));
  }
  const peekBy = new Map();
  for (const row of peek) {
    if (isObj(row)) peekBy.set(keyOf(String(row.ticket ?? "?"), String(row.client ?? "?")), row);
  }
  const tickets = [];
  const seen = new Set();
  for (const row of tasks) {
    if (!isObj(row)) continue;
    const ticketId = String(row.ticket_id ?? "?");
    const client = String(row.client ?? "?");
    const key = keyOf(ticketId, client);
    // Stamp before the terminal check: cw may still be tearing a session down
    // after the queue recorded the ticket terminal, and without this the
    // peek-only pass below would resurrect it.
    seen.add(key);
    const rowStatus = String(row.status || "pending");
    if (TERMINAL_STATUSES.has(rowStatus)) continue;
    tickets.push(ticketFromTask(row, ticketId, client, rowStatus, peekBy.get(key)));
  }
  for (const [key, row] of peekBy) {
    if (!seen.has(key)) tickets.push(ticketFromPeekOnly(row));
  }
  for (const t of tickets) t.surface = t.session === null ? null : (surfaceBy.get(t.session) ?? null);
  const clients = isObj(status)
    ? Object.entries(status)
        .filter(([, row]) => isObj(row))
        .map(([name, row]) => clientFromStatus(name, row))
    : [];
  return { tickets, clients };
}

function gateReason(client) {
  const reason = client.skipReason;
  if (reason === null || reason === undefined || BENIGN_SKIP_REASONS.has(reason)) return null;
  return String(reason);
}

// BLOCKED > NEEDS_YOU > FINE. A client with no tickets passes [] -- the
// blocked-and-silent case, not a special path.
export function attentionOf(client, tickets) {
  if (client) {
    if (client.blockedBranch !== null || gateReason(client) !== null) return "blocked";
    if (client.needsAttn > 0) return "needs_you";
  }
  if (tickets.some((t) => t.recommend === "STOP" || t.recommend === "PEEK")) return "needs_you";
  return "fine";
}

export function shortTag(client) {
  if (!client) return null;
  if (client.blockedBranch !== null) return "BLOCKED";
  const reason = gateReason(client);
  if (reason !== null) return reason.slice(0, TAG_MAX_CHARS);
  if (client.needsAttn > 0) return "NEEDS YOU";
  return null;
}

export function detailLines(client) {
  if (!client) return [];
  const lines = [];
  if (client.blockedBranch !== null) lines.push(`blocked branch: ${client.blockedBranch}`);
  const reason = gateReason(client);
  if (reason !== null) lines.push(`skip: ${reason}`);
  if (client.freshnessDetail !== null) lines.push(`why: ${client.freshnessDetail}`);
  if (client.needsAttn > 0) lines.push(`needs attention: ${client.needsAttn}`);
  return lines;
}

const ATTENTION_RANK = { blocked: 0, needs_you: 1, fine: 2 };

// The clients that earn a row: every one with an active ticket, plus every one
// that is notable. Tracks come from clients, not tickets, so a client cw
// refuses to dispatch for (no session, no ticket) is still on the board.
export function buildView({ tickets, clients }) {
  const byClient = new Map();
  for (const t of tickets) {
    if (!byClient.has(t.client)) byClient.set(t.client, []);
    byClient.get(t.client).push(t);
  }
  const clientRows = new Map(clients.map((c) => [c.name, c]));
  const names = new Set(byClient.keys());
  for (const c of clients) {
    if (attentionOf(c, byClient.get(c.name) ?? []) !== "fine") names.add(c.name);
  }
  return [...names]
    .map((name) => {
      const client = clientRows.get(name) ?? null;
      const rows = byClient.get(name) ?? [];
      return {
        name,
        attention: attentionOf(client, rows),
        laneCap: client?.skipReason === LANE_CAP_SKIP_REASON,
        tag: rows.length ? null : shortTag(client),
        detail: detailLines(client),
        tickets: rows,
      };
    })
    .sort((a, b) => ATTENTION_RANK[a.attention] - ATTENTION_RANK[b.attention] || a.name.localeCompare(b.name));
}

const SOURCES = {
  tasks: { args: ["dev-queue", "tasks", "--json"], valid: Array.isArray },
  peek: { args: ["queue", "peek", "--json"], valid: Array.isArray },
  status: { args: ["dev-queue", "status", "--json"], valid: isObj },
  sessions: { args: ["session", "list", "--json"], valid: Array.isArray },
};

// Demand-driven shared cache. `get()` never blocks on cw: it returns what is
// cached and, if a source is older than intervalMs and not already in flight,
// starts one refresh. Last good data is kept when a refresh fails; the failure
// shows up in `sources`, and `stale` once data is older than 3 intervals.
export function createFeed({ run, now = Date.now, intervalMs = 20_000 }) {
  const state = Object.fromEntries(
    Object.keys(SOURCES).map((name) => [
      name,
      { data: null, okAt: null, attemptAt: -Infinity, error: null, inflight: null },
    ]),
  );
  let version = 0;
  let memo = { version: -1, view: [] };

  function refresh(name) {
    const s = state[name];
    if (s.inflight) return s.inflight;
    s.attemptAt = now();
    s.inflight = Promise.resolve()
      .then(() => run(SOURCES[name].args))
      .then((data) => {
        if (!SOURCES[name].valid(data))
          throw new Error(`unexpected payload shape from cw ${SOURCES[name].args.join(" ")}`);
        s.data = data;
        s.okAt = now();
        s.error = null;
        version += 1;
      })
      .catch((err) => {
        s.error = String(err?.message ?? err).slice(0, 300);
      })
      .finally(() => {
        s.inflight = null;
      });
    return s.inflight;
  }

  function touch() {
    for (const name of Object.keys(SOURCES)) {
      const s = state[name];
      if (!s.inflight && now() - s.attemptAt >= intervalMs) refresh(name);
    }
  }

  function snapshot() {
    const t = now();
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
            tasks: state.tasks.data ?? [],
            peek: state.peek.data ?? [],
            status: state.status.data ?? {},
            sessions: state.sessions.data ?? [],
          }),
        ),
      };
    }
    const ages = Object.values(state).map((s) => (s.okAt === null ? Infinity : t - s.okAt));
    return {
      ready: ticketSourcesUp,
      stale: !ticketSourcesUp || Math.max(...ages.slice(0, 2)) > intervalMs * 3,
      generatedAt: new Date(t).toISOString(),
      sources,
      clients: memo.view,
    };
  }

  return {
    // wait=true resolves after in-flight refreshes settle (tests, smoke).
    async get({ wait = false } = {}) {
      touch();
      if (wait)
        await Promise.all(
          Object.values(state)
            .map((s) => s.inflight)
            .filter(Boolean),
        );
      return snapshot();
    },
  };
}
