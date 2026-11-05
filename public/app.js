// cw cockpit: `claude agents --json` (liveness) joined with the cw feed
// (/api/cw: ticket, stage, lane, PR state, client attention). Background
// sessions attach in xterm.js; terminal-owned ones are view-only.
(() => {
  const token = new URLSearchParams(location.search).get("t") ?? "";
  const q = `t=${encodeURIComponent(token)}`;
  const listEl = document.getElementById("list");
  const tabsEl = document.getElementById("tabs");
  const panesEl = document.getElementById("panes");
  const emptyEl = document.getElementById("empty");
  const errEl = document.getElementById("err");
  const cwStatusEl = document.getElementById("cwstatus");
  const countEl = document.getElementById("count");
  const tabs = new Map(); // id -> {tab, dot, label, pane, term, fit, ws, banner}
  let active = null;
  let agents = [];
  let cw = { ready: false, stale: true, clients: [], sources: {} };
  let lastSignature = "";

  // xterm stylesheet is token-gated like everything else, so link it with the token.
  document.getElementById("xtermcss").href = `/vendor/xterm.css?${q}`;

  const isAttachable = (a) => a?.kind === "background" && typeof a.id === "string";
  const stateOf = (a) => a.state ?? a.status ?? "unknown";
  // claude agents reports background sessions as working/blocked/done and
  // interactive ones as busy/idle; fold both vocabularies into one.
  const dotClass = (a) => {
    const s = stateOf(a);
    if (s === "working" || s === "busy") return "working";
    if (s === "done") return "done";
    if (s === "blocked" || s === "needs_input") return "blocked";
    return "";
  };
  const rank = (a) => ({ working: 0, busy: 0, blocked: 1, needs_input: 1 }[stateOf(a)] ?? 2);
  const keyOf = (a) => a.id ?? a.sessionId ?? `${a.pid}`;
  const shortCwd = (cwd) => (cwd ?? "(unknown)").replace(/^\/home\/[^/]+\//, "~/");
  const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${Math.round(m % 60)}m` : `${Math.round(m)}m`);

  // How a ticket looks when no live agent is linked: from cw's own status.
  const TICKET_DOT = { running: "working", blocked_on_user: "blocked", awaiting_operator_signoff: "blocked" };

  function ticketView(t, agentById) {
    const agent = t.surface ? agentById.get(t.surface) : null;
    const stripe = t.recommend === "STOP" ? "bad" : t.recommend === "PEEK" || TICKET_DOT[t.status] === "blocked" ? "warn" : (agent ? dotClass(agent) : TICKET_DOT[t.status] ?? "") || "idle";
    const meta = [
      t.lane ? `lane ${t.lane}` : null,
      t.attempts ? `try ${t.attempts}` : null,
      t.prState && t.prState !== "UNKNOWN" ? `PR ${t.prState.toLowerCase()}` : null,
      t.live && t.idleMin >= 1 ? `idle ${fmtMin(t.idleMin)}` : null,
      // cw says running but the daemon says the session ended: a wedge candidate.
      t.live && agent && ["done", "stopped"].includes(stateOf(agent)) ? `daemon: ${stateOf(agent)}` : null,
      t.status === "pending" ? "queued" : t.status === "blocked_on_user" ? "needs you" : null,
    ].filter(Boolean);
    return {
      agent,
      dot: agent ? dotClass(agent) : TICKET_DOT[t.status] ?? "",
      stripe,
      title: `#${t.ticketId}${t.stage ? ` · ${t.stage}` : ""}`,
      meta: meta.join(" · "),
      badge: t.recommend === "STOP" ? ["STOP", "bad"] : t.recommend === "PEEK" ? ["PEEK", "warn"] : [t.live ? "live" : t.status.replace(/_/g, " "), ""],
      reason: t.recommend !== "WAIT" ? t.reason : "",
    };
  }

  function buildModel() {
    const agentById = new Map(agents.filter((a) => typeof a.id === "string").map((a) => [a.id, a]));
    const linked = new Set();
    const clients = cw.clients.map((c) => {
      const tickets = c.tickets.map((t) => {
        const v = ticketView(t, agentById);
        if (v.agent) linked.add(v.agent.id);
        return { t, v };
      });
      return { ...c, rows: tickets };
    });
    // Sessions that are not an active cw ticket: orchestrators, terminals, strays.
    const rest = agents.filter((a) => !linked.has(a.id) && (stateOf(a) !== "done" || a.kind === "interactive"));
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

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function row({ attachKey, label, stripe, dot, title, sub, badge, tip }) {
    const b = el("button", `row s-${stripe || "idle"}${attachKey ? "" : " locked"}${attachKey && attachKey === active ? " active" : ""}`);
    b.type = "button";
    if (attachKey) {
      b.dataset.attach = attachKey;
      b.dataset.label = label;
    } else b.setAttribute("aria-disabled", "true");
    b.title = tip;
    const text = el("span", "rowtext");
    text.append(el("span", "name", title));
    if (sub) text.append(el("span", "hint", sub));
    b.append(el("span", `dot ${dot}`), text, el("span", `tag ${badge[1] ?? ""}`, badge[0]));
    return b;
  }

  function renderList() {
    const model = buildModel();
    // Skip the DOM rebuild when nothing visible changed: rebuilding on every
    // poll dropped taps that landed mid-render and reset the scroll position.
    const signature = JSON.stringify([model.clients.map((c) => [c.name, c.attention, c.tag, c.detail, c.rows.map(({ t, v }) => [t, v.agent && stateOf(v.agent)])]), model.sessions.map((g) => [g.cwd, g.items.map((a) => [keyOf(a), a.name, a.kind, stateOf(a)])]), active]);
    if (signature === lastSignature) return;
    lastSignature = signature;

    const nTickets = model.clients.reduce((n, c) => n + c.rows.length, 0);
    const nSessions = model.sessions.reduce((n, g) => n + g.items.length, 0);
    countEl.textContent = `${nTickets}+${nSessions}`;
    const scroll = listEl.scrollTop;
    listEl.replaceChildren();

    if (model.clients.length) listEl.append(el("div", "section", "cw queue"));
    for (const c of model.clients) {
      const head = el("div", "client");
      head.title = c.detail.join("\n") || c.name;
      head.append(el("span", `lamp ${c.attention}${c.laneCap ? " laneCap" : ""}`), el("span", "cname", c.name));
      if (c.tag) head.append(el("span", `tag ${c.attention === "blocked" && !c.laneCap ? "bad" : "warn"}`, c.tag));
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
            stripe: dotClass(a) || "idle",
            dot: dotClass(a),
            title: a.name ?? a.id ?? "(unnamed)",
            sub: can ? "" : "terminal-owned · view only",
            badge: [`${can ? "bg" : "tty"} ${stateOf(a)}`, ""],
            tip: can ? "attach" : "Owned by a terminal session; not attachable from here.",
          }),
        );
      }
    }
    listEl.scrollTop = scroll;
  }

  // One delegated handler: rows are rebuilt, the listener is not.
  listEl.addEventListener("click", (e) => {
    const r = e.target.closest(".row");
    if (!r?.dataset.attach) return;
    const a = agents.find((x) => x.id === r.dataset.attach);
    if (a && isAttachable(a)) openSession(a, r.dataset.label);
  });

  function updateTabs() {
    for (const [id, t] of tabs) {
      const a = agents.find((x) => x.id === id);
      t.dot.className = `dot ${a ? dotClass(a) : ""}`;
    }
  }

  async function pollAgents() {
    try {
      const r = await fetch(`/api/agents?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      agents = await r.json();
      errEl.textContent = "";
      renderList();
      updateTabs();
    } catch (e) {
      errEl.textContent = `agents poll failed: ${e.message}`;
    }
  }

  function renderCwStatus() {
    const down = Object.entries(cw.sources ?? {}).filter(([, s]) => !s.ok).map(([n]) => n);
    const age = (cw.sources?.tasks?.okAt ?? cw.sources?.peek?.okAt) ? Math.round((Date.now() - (cw.sources.tasks?.okAt ?? cw.sources.peek.okAt)) / 1000) : null;
    cwStatusEl.className = cw.ready && !cw.stale && !down.length ? "" : "bad";
    cwStatusEl.textContent = !cw.ready
      ? `cw: ${down.length ? "unavailable" : "loading…"}`
      : `cw: ${cw.stale ? "STALE" : "ok"}${age !== null ? ` · ${age}s ago` : ""}${down.length ? ` · ${down.join(", ")} down` : ""}`;
    cwStatusEl.title = Object.entries(cw.sources ?? {}).map(([n, s]) => `${n}: ${s.ok ? "ok" : s.error ?? "never fetched"}`).join("\n");
  }

  async function pollCw() {
    try {
      const r = await fetch(`/api/cw?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cw = await r.json();
    } catch (e) {
      cw = { ...cw, ready: false, stale: true, sources: { cockpit: { ok: false, error: e.message } } };
    }
    renderCwStatus();
    renderList();
  }

  function setActive(id) {
    active = id;
    for (const [tid, t] of tabs) {
      t.tab.classList.toggle("active", tid === id);
      t.tab.firstChild.setAttribute("aria-selected", String(tid === id));
      t.pane.classList.toggle("active", tid === id);
    }
    emptyEl.style.display = tabs.size ? "none" : "";
    const t = tabs.get(id);
    if (t) {
      t.fit.fit();
      t.term.focus();
    }
    lastSignature = ""; // active row highlight changed
    renderList();
  }

  function connect(t, id) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const dims = `rows=${t.term.rows}&cols=${t.term.cols}`;
    const ws = new WebSocket(`${proto}://${location.host}/pty?id=${id}&${dims}&${q}`);
    ws.binaryType = "arraybuffer";
    t.ws = ws;
    t.banner.classList.remove("show");
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        if (msg.type === "exit") {
          t.banner.textContent = `detached (exit ${msg.code}). Tap here to reattach.${msg.stderr ? " " + msg.stderr : ""}`;
          t.banner.classList.add("show");
        }
        return;
      }
      t.term.write(new Uint8Array(ev.data));
    });
    ws.addEventListener("close", () => {
      if (!t.banner.classList.contains("show")) {
        t.banner.textContent = "connection closed. Tap here to reattach.";
        t.banner.classList.add("show");
      }
    });
  }

  function openSession(a, labelText) {
    const id = a.id;
    if (tabs.has(id)) return setActive(id);

    // Tab = one bordered box holding two real buttons: select and close.
    const tab = el("div", "tab");
    tab.setAttribute("role", "presentation");
    const main = el("button", "tabmain");
    main.type = "button";
    main.setAttribute("role", "tab");
    const dot = el("span", `dot ${dotClass(a)}`);
    const label = el("span", "", labelText ?? a.name ?? id);
    main.append(dot, label);
    const x = el("button", "x", "×");
    x.type = "button";
    x.setAttribute("aria-label", `close ${labelText ?? a.name ?? id}`);
    tab.append(main, x);

    const pane = el("div", "pane");
    const banner = el("button", "banner");
    banner.type = "button";
    const host = el("div");
    host.style.height = "100%";
    pane.append(host, banner);
    tabsEl.append(tab);
    panesEl.append(pane);

    const cs = getComputedStyle(document.documentElement);
    const term = new Terminal({
      fontFamily: "ui-monospace, 'DejaVu Sans Mono', monospace",
      fontSize: 13,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: cs.getPropertyValue("--term-bg").trim(),
        foreground: cs.getPropertyValue("--term-fg").trim(),
      },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    const t = { tab, dot, label, pane, term, fit, ws: null, banner };
    tabs.set(id, t);
    setActive(id); // pane must be visible before open()/fit() can measure it
    term.open(host);
    // WebGL renderer: the default DOM renderer chokes on a TUI that redraws
    // constantly, worst on phones. Fall back silently if the GPU says no.
    try {
      const gl = new WebglAddon.WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      term.loadAddon(gl);
    } catch {
      /* stay on the DOM renderer */
    }
    fit.fit();

    term.onData((data) => t.ws?.readyState === WebSocket.OPEN && t.ws.send(JSON.stringify({ type: "input", data })));
    term.onResize(({ rows, cols }) => t.ws?.readyState === WebSocket.OPEN && t.ws.send(JSON.stringify({ type: "resize", rows, cols })));
    new ResizeObserver(() => active === id && fit.fit()).observe(pane);

    main.addEventListener("click", () => setActive(id));
    x.addEventListener("click", () => closeSession(id));
    banner.addEventListener("click", () => connect(t, id));
    connect(t, id);
  }

  function closeSession(id) {
    const t = tabs.get(id);
    if (!t) return;
    t.ws?.close();
    t.term.dispose();
    t.tab.remove();
    t.pane.remove();
    tabs.delete(id);
    setActive(tabs.size ? [...tabs.keys()].pop() : null);
  }

  // Phone key bar: touch keyboards have no Esc / Ctrl / arrows / Shift+Tab.
  const KEYS = {
    esc: "\x1b", "ctrl-c": "\x03", "ctrl-z": "\x1a", tab: "\t", "shift-tab": "\x1b[Z",
    up: "\x1b[A", down: "\x1b[B", right: "\x1b[C", left: "\x1b[D", enter: "\r",
  };
  document.getElementById("keys").addEventListener("pointerdown", (e) => {
    const btn = e.target.closest("button[data-k]");
    if (!btn) return;
    e.preventDefault(); // keep terminal focus so the soft keyboard stays up
    const t = tabs.get(active);
    if (t?.ws?.readyState === WebSocket.OPEN) {
      t.ws.send(JSON.stringify({ type: "input", data: KEYS[btn.dataset.k] }));
    }
  });

  pollAgents();
  pollCw();
  setInterval(pollAgents, 3000);
  // The server caches cw and refreshes only when its data is older than the
  // interval, so polling this fast costs nothing extra.
  setInterval(pollCw, 5000);
})();
