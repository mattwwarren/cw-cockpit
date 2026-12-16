// The Cockpit rail: cw tickets and Claude sessions, joined and rendered as one list.
import { closestFrom, countEl, cwStatusEl, el, listEl } from "../core/dom.js";
import { state } from "../core/state.js";
import { UUID_RE } from "../lib/claude-agent.js";
import { KIND_CLAUDE, KIND_TMUX } from "../lib/kinds.js";
import {
  agentStatus,
  dotClass,
  isAttachable,
  keyOf,
  lampLabel,
  rank,
  shortCwd,
  stateOf,
  ticketView,
} from "../lib/sessions.js";
import { openSession } from "./tabs.js";

let lastSignature = "";

// The rail highlights the session whose pane has focus in the visible tab.
function activeKey() {
  return state.activeTab?.focus?.key ?? null;
}

// Force the next renderList() to rebuild the rail (the active-row highlight or layout changed).
export function invalidateRail() {
  lastSignature = "";
  renderList();
}

function buildModel() {
  const agentById = new Map(state.agents.filter((a) => typeof a.id === "string").map((a) => [a.id, a]));
  const linked = new Set();
  const clients = state.cw.clients.map((c) => {
    const tickets = c.tickets.map((t) => {
      const v = ticketView(t, agentById);
      if (v.agent) linked.add(v.agent.id);
      return { t, v };
    });
    return { ...c, rows: tickets };
  });
  // Attachable background sessions that are not an active cw ticket.
  const rest = state.agents.filter((a) => !linked.has(a.id) && isAttachable(a) && stateOf(a) !== "done");
  const groups = new Map();
  for (const a of rest) {
    const key = shortCwd(a.cwd);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(a);
  }
  const sessions = [...groups]
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([cwd, items]) => ({ cwd, items: items.sort((x, y) => rank(x) - rank(y)) }));
  return { clients, sessions };
}

/**
 * @param {{ attachKey: string | null, kind?: string, id?: string, label: string, stripe: string,
 *   dot: string, title: string, sub: string, badge: string[], tip: string }} spec
 */
function row({ attachKey, kind = KIND_CLAUDE, id, label, stripe, dot, title, sub, badge, tip }) {
  const b = el(
    "button",
    `row s-${stripe || "idle"}${attachKey ? "" : " locked"}${attachKey && attachKey === activeKey() ? " active" : ""}`,
  );
  b.type = "button";
  if (attachKey) {
    b.dataset.attach = attachKey;
    b.dataset.kind = kind;
    b.dataset.id = id ?? attachKey;
    b.dataset.label = label;
  } else b.setAttribute("aria-disabled", "true");
  b.title = tip;
  const text = el("span", "rowtext");
  text.append(el("span", "name", title));
  if (sub) text.append(el("span", "hint", sub));
  b.append(el("span", `dot ${dot}`), text, el("span", `tag ${badge[1] ?? ""}`, badge[0]));
  return b;
}

export function renderList() {
  const model = buildModel();
  // Skip the DOM rebuild when nothing visible changed: rebuilding on every
  // poll dropped taps that landed mid-render and reset the scroll position.
  const signature = JSON.stringify([
    state.agentsOk,
    model.clients.map((c) => [
      c.name,
      c.attention,
      c.tag,
      c.detail,
      c.rows.map(({ t, v }) => [t, v.agent && stateOf(v.agent)]),
    ]),
    model.sessions.map((g) => [g.cwd, g.items.map((a) => [keyOf(a), a.name, a.kind, stateOf(a)])]),
    activeKey(),
  ]);
  if (signature === lastSignature) return;
  lastSignature = signature;

  const nTickets = model.clients.reduce((n, c) => n + c.rows.length, 0);
  const nSessions = model.sessions.reduce((n, g) => n + g.items.length, 0);
  countEl.textContent = `${nTickets} tickets · ${nSessions} sessions`;
  const scroll = listEl.scrollTop;
  listEl.replaceChildren();

  if (model.clients.length) listEl.append(el("div", "section", "cw queue"));
  for (const c of model.clients) {
    const head = el("div", "client");
    head.title = c.detail.join("\n") || c.name;
    const lamp = el("span", `lamp ${c.attention}${c.laneCap ? " laneCap" : ""}`);
    lamp.append(el("span", "sr-only", lampLabel(c.attention, c.laneCap)));
    head.append(lamp, el("span", "cname", c.name));
    // A lamp that is not "fine" always says so in visible words (colour alone must not carry meaning).
    const word = c.tag || (c.attention === "fine" ? "" : lampLabel(c.attention, c.laneCap));
    if (word) head.append(el("span", `tag ${c.attention === "blocked" && !c.laneCap ? "bad" : "warn"}`, word));
    head.append(el("span", "count", c.rows.length ? String(c.rows.length) : ""));
    listEl.append(head);
    if (c.attention !== "fine" && c.detail.length) listEl.append(el("div", "whyline", c.detail.join(" · ")));
    for (const { t, v } of c.rows) {
      listEl.append(
        row({
          attachKey: isAttachable(v.agent) ? v.agent.id : null,
          label: `${c.name} #${t.ticketId}`,
          stripe: v.stripe,
          dot: v.dot,
          title: v.title,
          sub: v.reason ? `${v.meta}${v.meta ? " · " : ""}${v.reason}` : v.meta,
          badge: v.badge,
          tip: isAttachable(v.agent) ? "attach" : t.live ? "running, but no attachable daemon session" : "not running",
        }),
      );
    }
  }

  if (nSessions) listEl.append(el("div", "section", "sessions"));
  for (const { cwd, items } of model.sessions) {
    listEl.append(el("div", "group", cwd));
    for (const a of items) {
      const can = isAttachable(a);
      listEl.append(
        row({
          attachKey: can ? a.id : null,
          label: a.name ?? a.id,
          stripe: state.agentsOk ? dotClass(a) || "idle" : "idle",
          dot: state.agentsOk ? dotClass(a) : "",
          title: a.name ?? a.id ?? "(unnamed)",
          sub: can ? "" : "terminal-owned · view only",
          badge: [`${can ? "bg" : "tty"} ${state.agentsOk ? agentStatus(a) : "status unavailable"}`, ""],
          tip: `${can ? "Attach" : "Owned by a terminal session; not attachable from here."} Reported by Claude; usage limits and model progress are not verified.`,
        }),
      );
    }
  }
  listEl.scrollTop = scroll;
}

export function renderCwStatus() {
  const cw = state.cw;
  const down = Object.entries(cw.sources ?? {})
    .filter(([, s]) => !s.ok)
    .map(([n]) => n);
  const age =
    (cw.sources?.tasks?.okAt ?? cw.sources?.peek?.okAt)
      ? Math.round((Date.now() - (cw.sources.tasks?.okAt ?? cw.sources.peek.okAt)) / 1000)
      : null;
  cwStatusEl.className = cw.ready && !cw.stale && !down.length ? "" : "bad";
  cwStatusEl.textContent = !cw.ready
    ? `cw: ${down.length ? "unavailable" : "loading…"}`
    : `cw: ${cw.stale ? "STALE" : "ok"}${age !== null ? ` · ${age}s ago` : ""}${down.length ? ` · ${down.join(", ")} down` : ""}`;
  cwStatusEl.title = Object.entries(cw.sources ?? {})
    .map(([n, s]) => `${n}: ${s.ok ? "ok" : (s.error ?? "never fetched")}`)
    .join("\n");
}

// One delegated handler: rows are rebuilt, the listener is not.
export function initRail() {
  listEl.addEventListener("click", (e) => {
    const r = closestFrom(e, ".row");
    if (!r?.dataset.attach) return;
    const { kind, id, label } = r.dataset;
    if (kind === KIND_TMUX) return openSession({ kind, id, label, dot: "" });
    const a = state.agents.find((x) => x.id === id);
    if (a && isAttachable(a)) {
      const matches = state.agents.filter((agent) => agent.id === id);
      const expectedSessionId =
        matches.length === 1 && UUID_RE.test(matches[0].sessionId ?? "") ? matches[0].sessionId : undefined;
      openSession({ kind, id, label, dot: dotClass(a), expectedSessionId });
    }
  });
}
