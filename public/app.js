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
  let terminals = []; // cockpit-hosted tmux sessions
  let lastSignature = "";

  // xterm stylesheet is token-gated like everything else, so link it with the token.
  const xtermCss = document.getElementById("xtermcss");
  if (xtermCss instanceof HTMLLinkElement) xtermCss.href = `/vendor/xterm.css?${q}`;

  // event.target is an EventTarget; narrow it to the nearest matching HTMLElement.
  /**
   * @param {Event} e
   * @param {string} selector
   * @returns {HTMLElement | null}
   */
  const closestFrom = (e, selector) => {
    const found = e.target instanceof Element ? e.target.closest(selector) : null;
    return found instanceof HTMLElement ? found : null;
  };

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
  const rank = (a) => ({ working: 0, busy: 0, blocked: 1, needs_input: 1 })[stateOf(a)] ?? 2;
  const keyOf = (a) => a.id ?? a.sessionId ?? `${a.pid}`;
  const shortCwd = (cwd) => (cwd ?? "(unknown)").replace(/^\/home\/[^/]+\//, "~/");
  const fmtMin = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${Math.round(m % 60)}m` : `${Math.round(m)}m`);

  // How a ticket looks when no live agent is linked: from cw's own status.
  const TICKET_DOT = { running: "working", blocked_on_user: "blocked", awaiting_operator_signoff: "blocked" };

  function ticketView(t, agentById) {
    const agent = t.surface ? agentById.get(t.surface) : null;
    const stripe =
      t.recommend === "STOP"
        ? "bad"
        : t.recommend === "PEEK" || TICKET_DOT[t.status] === "blocked"
          ? "warn"
          : (agent ? dotClass(agent) : (TICKET_DOT[t.status] ?? "")) || "idle";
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
      dot: agent ? dotClass(agent) : (TICKET_DOT[t.status] ?? ""),
      stripe,
      title: `#${t.ticketId}${t.stage ? ` · ${t.stage}` : ""}`,
      meta: meta.join(" · "),
      badge:
        t.recommend === "STOP"
          ? ["STOP", "bad"]
          : t.recommend === "PEEK"
            ? ["PEEK", "warn"]
            : [t.live ? "live" : t.status.replace(/_/g, " "), ""],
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

  /**
   * @param {{ attachKey: string | null, kind?: string, id?: string, label: string, stripe: string,
   *   dot: string, title: string, sub: string, badge: string[], tip: string }} spec
   */
  function row({ attachKey, kind = "claude", id, label, stripe, dot, title, sub, badge, tip }) {
    const b = el(
      "button",
      `row s-${stripe || "idle"}${attachKey ? "" : " locked"}${attachKey && attachKey === active ? " active" : ""}`,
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

  function renderList() {
    const model = buildModel();
    // Skip the DOM rebuild when nothing visible changed: rebuilding on every
    // poll dropped taps that landed mid-render and reset the scroll position.
    const signature = JSON.stringify([
      terminals.map((x) => [x.name, x.label, x.attached, x.command]),
      model.clients.map((c) => [
        c.name,
        c.attention,
        c.tag,
        c.detail,
        c.rows.map(({ t, v }) => [t, v.agent && stateOf(v.agent)]),
      ]),
      model.sessions.map((g) => [g.cwd, g.items.map((a) => [keyOf(a), a.name, a.kind, stateOf(a)])]),
      active,
    ]);
    if (signature === lastSignature) return;
    lastSignature = signature;

    const nTickets = model.clients.reduce((n, c) => n + c.rows.length, 0);
    const nSessions = model.sessions.reduce((n, g) => n + g.items.length, 0);
    countEl.textContent = `${nTickets}+${terminals.length}+${nSessions}`;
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
            tip: isAttachable(v.agent)
              ? "attach"
              : t.live
                ? "running, but no attachable daemon session"
                : "not running",
          }),
        );
      }
    }

    if (terminals.length) listEl.append(el("div", "section", "terminals"));
    for (const term of terminals) {
      const wrap = el("div", "rowwrap");
      wrap.append(
        row({
          attachKey: `tmux:${term.name}`,
          kind: "tmux",
          id: term.name,
          label: term.label,
          stripe: term.attached ? "working" : "idle",
          dot: term.attached ? "working" : "",
          title: term.label,
          sub: `${shortCwd(term.dir)}${term.command ? ` · ${term.command}` : ""}`,
          badge: [term.attached ? "open" : "kept", ""],
          tip: "attach (this session keeps running when you close the tab)",
        }),
      );
      const end = el("button", "endbtn", "×");
      end.type = "button";
      end.title = "end this session (kills it)";
      end.setAttribute("aria-label", `end ${term.label}`);
      end.addEventListener("click", () => endTerminal(term));
      wrap.append(end);
      listEl.append(wrap);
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
    const r = closestFrom(e, ".row");
    if (!r?.dataset.attach) return;
    const { attach: key, kind, id, label } = r.dataset;
    if (kind === "tmux") return openTab({ key, kind, id, label, dot: "working" });
    const a = agents.find((x) => x.id === id);
    if (a && isAttachable(a)) openTab({ key, kind, id, label, dot: dotClass(a) });
  });

  function updateTabs() {
    for (const t of tabs.values()) {
      if (t.kind === "claude") {
        const a = agents.find((x) => x.id === t.id);
        t.dot.className = `dot ${a ? dotClass(a) : ""}`;
      } else {
        t.dot.className = `dot ${terminals.some((x) => x.name === t.id) ? "working" : "done"}`;
      }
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

  function connect(t) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const dims = `rows=${t.term.rows}&cols=${t.term.cols}`;
    const ws = new WebSocket(
      `${proto}://${location.host}/pty?kind=${t.kind}&id=${encodeURIComponent(t.id)}&${dims}&${q}`,
    );
    ws.binaryType = "arraybuffer";
    t.ws = ws;
    t.banner.classList.remove("show");
    ws.addEventListener("message", (ev) => {
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        if (msg.type === "exit") {
          t.banner.textContent = `detached (exit ${msg.code}). Tap here to reattach.${msg.stderr ? ` ${msg.stderr}` : ""}`;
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

  function openTab({ key, kind, id, label: labelText, dot: dotCls }) {
    if (tabs.has(key)) return setActive(key);

    // Tab = one bordered box holding two real buttons: select and close.
    const tab = el("div", "tab");
    tab.setAttribute("role", "presentation");
    const main = el("button", "tabmain");
    main.type = "button";
    main.setAttribute("role", "tab");
    const dot = el("span", `dot ${dotCls}`);
    const label = el("span", "", labelText ?? id);
    main.append(dot, label);
    const x = el("button", "x", "×");
    x.type = "button";
    x.setAttribute("aria-label", `close ${labelText ?? id}`);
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
    const t = { key, kind, id, tab, dot, label, pane, term, fit, ws: null, banner };
    tabs.set(key, t);
    setActive(key); // pane must be visible before open()/fit() can measure it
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
    term.onResize(
      ({ rows, cols }) =>
        t.ws?.readyState === WebSocket.OPEN && t.ws.send(JSON.stringify({ type: "resize", rows, cols })),
    );
    new ResizeObserver(() => active === key && fit.fit()).observe(pane);

    main.addEventListener("click", () => setActive(key));
    x.addEventListener("click", () => closeSession(key));
    banner.addEventListener("click", () => connect(t));
    connect(t);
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
    esc: "\x1b",
    "ctrl-c": "\x03",
    "ctrl-z": "\x1a",
    tab: "\t",
    "shift-tab": "\x1b[Z",
    up: "\x1b[A",
    down: "\x1b[B",
    right: "\x1b[C",
    left: "\x1b[D",
    enter: "\r",
  };
  document.getElementById("keys").addEventListener("pointerdown", (e) => {
    const btn = closestFrom(e, "button[data-k]");
    if (!btn) return;
    e.preventDefault(); // keep terminal focus so the soft keyboard stays up
    const t = tabs.get(active);
    if (t?.ws?.readyState === WebSocket.OPEN) {
      t.ws.send(JSON.stringify({ type: "input", data: KEYS[btn.dataset.k] }));
    }
  });

  // ---------- cockpit-hosted terminals ----------
  async function pollTerminals() {
    try {
      const r = await fetch(`/api/terminals?${q}`);
      if (!r.ok) return;
      terminals = (await r.json()).terminals ?? [];
      renderList();
      updateTabs();
    } catch {
      /* next poll */
    }
  }

  async function endTerminal(term) {
    if (!confirm(`End "${term.label}"?\n\nThis kills the session and anything running in it.`)) return;
    try {
      const r = await fetch(`/api/terminals/kill?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: term.name }),
      });
      if (!r.ok && r.status !== 404) throw new Error((await r.json()).error ?? `HTTP ${r.status}`);
      closeSession(`tmux:${term.name}`);
    } catch (e) {
      errEl.textContent = `end failed: ${e.message}`;
    }
    pollTerminals();
  }

  // ---------- workspace tree + launcher ----------
  const treeList = document.getElementById("treelist");
  const treeMsg = document.getElementById("treemsg");
  const menuEl = document.getElementById("menu");
  const nodes = new Map(); // path -> { open, entries, loaded, loading, error }
  let launchInfo = { root: "", default: null, launchers: [], shellAccess: true, warnings: [] };
  let launchRoot = "workspace";
  let clickTimer = null;
  let menuPath = null;

  const store = {
    get: (k) => {
      try {
        return localStorage.getItem(k);
      } catch {
        return null;
      }
    },
    set: (k, v) => {
      try {
        localStorage.setItem(k, v);
      } catch {
        /* private mode */
      }
    },
  };
  function applyCollapsed(collapsed) {
    document.body.classList.toggle("tree-collapsed", collapsed);
    store.set("cockpit.tree.collapsed", collapsed ? "1" : "0");
    for (const t of tabs.values()) if (t.key === active) requestAnimationFrame(() => t.fit.fit());
  }
  const stored = store.get("cockpit.tree.collapsed");
  document.body.classList.toggle(
    "tree-collapsed",
    stored === null ? matchMedia("(max-width: 700px)").matches : stored === "1",
  );
  document.getElementById("treecollapse").addEventListener("click", () => applyCollapsed(true));
  document.getElementById("treeopen").addEventListener("click", () => applyCollapsed(false));

  function setTreeMsg(text, bad = false) {
    treeMsg.textContent = text;
    treeMsg.className = bad ? "bad" : "";
  }

  async function refreshLaunchers() {
    try {
      const r = await fetch(`/api/launchers?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      launchInfo = await r.json();
      launchRoot = launchInfo.root.split("/").filter(Boolean).pop() ?? "workspace";
      if (launchInfo.warnings?.length)
        setTreeMsg(
          `config: ${launchInfo.warnings[0]}${launchInfo.warnings.length > 1 ? ` (+${launchInfo.warnings.length - 1} more)` : ""}`,
          true,
        );
      else if (!launchInfo.shellAccess)
        setTreeMsg("terminals are disabled on a LAN bind (COCKPIT_ALLOW_LAN_LAUNCH=1 enables)");
    } catch (e) {
      setTreeMsg(`launchers: ${e.message}`, true);
    }
  }

  async function loadNode(path) {
    const n = nodes.get(path) ?? { open: false, entries: [], loaded: false };
    nodes.set(path, n);
    if (n.loading) return;
    n.loading = true;
    try {
      const r = await fetch(`/api/tree?path=${encodeURIComponent(path)}&${q}`);
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      n.entries = body.entries;
      n.loaded = true;
      n.error = null;
    } catch (e) {
      n.error = e.message;
    } finally {
      n.loading = false;
      renderTree();
    }
  }

  function toggleNode(path) {
    const n = nodes.get(path) ?? { open: false, entries: [], loaded: false };
    nodes.set(path, n);
    n.open = !n.open;
    if (n.open && !n.loaded) loadNode(path);
    else renderTree();
  }

  function nodeRow({ name, path, depth, git, children }, isRoot = false) {
    const n = nodes.get(path);
    const wrap = el("div", `noderow${menuPath === path && !menuEl.hidden ? " menuopen" : ""}`);
    wrap.dataset.path = path;
    if (!children) wrap.dataset.leaf = "1";
    const main = el("button", `node${isRoot ? " isroot" : ""}`);
    main.type = "button";
    main.style.paddingLeft = `${8 + depth * 14}px`;
    main.setAttribute("role", "treeitem");
    main.title = "click to expand, double-click to launch the default, ⋯ for more";
    main.append(el("span", "caret", children ? (n?.open ? "▾" : "▸") : "·"), el("span", "nname", name));
    if (git) main.append(el("span", "tag", "git"));
    const more = el("button", "more", "⋯");
    more.type = "button";
    more.setAttribute("aria-label", `launch in ${name}`);
    more.title = "launch…";
    wrap.append(main, more);
    return wrap;
  }

  function renderTree() {
    const scroll = treeList.scrollTop;
    treeList.replaceChildren();
    treeList.append(nodeRow({ name: launchRoot, path: "", depth: 0, git: false, children: true }, true));
    const walk = (path, depth) => {
      const n = nodes.get(path);
      if (!n?.open) return;
      if (n.error) treeList.append(el("div", "nodeerr", n.error));
      else if (n.loading && !n.loaded) treeList.append(el("div", "nodeerr", "loading…"));
      for (const e of n.entries) {
        treeList.append(nodeRow({ ...e, depth }));
        walk(e.path, depth + 1);
      }
    };
    walk("", 1);
    treeList.scrollTop = scroll;
  }

  // -- menu --
  function closeMenu() {
    if (menuEl.hidden) return;
    menuEl.hidden = true;
    menuPath = null;
    renderTree();
  }

  async function showMenu(path, x, y) {
    menuPath = path;
    const draw = () => {
      menuEl.replaceChildren();
      menuEl.append(el("div", "menuhead", path || launchRoot));
      if (!launchInfo.shellAccess) {
        menuEl.append(el("div", "menunote", "Terminals are disabled while the server is bound to a LAN address."));
        return;
      }
      if (!launchInfo.launchers.length) menuEl.append(el("div", "menunote", "No launchers configured."));
      for (const l of launchInfo.launchers) {
        const b = el("button");
        b.type = "button";
        b.setAttribute("role", "menuitem");
        b.disabled = !l.available;
        b.append(
          el("span", "", l.label),
          el("span", "hint2", !l.available ? "not installed" : l.id === launchInfo.default ? "default" : ""),
        );
        b.addEventListener("click", () => {
          closeMenu();
          launch(path, l.id);
        });
        menuEl.append(b);
      }
    };
    draw();
    menuEl.hidden = false;
    const w = menuEl.offsetWidth;
    const h = menuEl.offsetHeight;
    menuEl.style.left = `${Math.max(4, Math.min(x, innerWidth - w - 4))}px`;
    menuEl.style.top = `${Math.max(4, Math.min(y, innerHeight - h - 4))}px`;
    renderTree();
    const firstItem = menuEl.querySelector("button:not(:disabled)");
    if (firstItem instanceof HTMLElement) firstItem.focus();
    // pick up config edits made since the page loaded
    refreshLaunchers().then(() => menuPath === path && !menuEl.hidden && draw());
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (!menuEl.hidden && !(e.target instanceof Node && menuEl.contains(e.target)) && !closestFrom(e, ".more"))
        closeMenu();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeMenu();
  });
  addEventListener("blur", closeMenu);
  addEventListener("resize", closeMenu);

  // -- launching --
  async function launch(path, launcherId) {
    setTreeMsg(`launching in ${path || launchRoot}…`);
    try {
      const r = await fetch(`/api/launch?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path, launcher: launcherId }),
      });
      const body = await r.json();
      if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
      setTreeMsg("");
      await pollTerminals();
      openTab({ key: `tmux:${body.name}`, kind: "tmux", id: body.name, label: body.label, dot: "working" });
    } catch (e) {
      setTreeMsg(e.message, true);
    }
  }
  function launchDefault(path) {
    if (!launchInfo.shellAccess)
      return setTreeMsg("terminals are disabled on a LAN bind (COCKPIT_ALLOW_LAN_LAUNCH=1 enables)", true);
    if (!launchInfo.default) return setTreeMsg("no default launcher configured", true);
    launch(path, launchInfo.default);
  }

  // -- tree gestures: click = browse, double-click = default launcher,
  //    right-click / long-press / ⋯ = choose a launcher --
  const pathOf = (target) => target.closest(".noderow")?.dataset.path;
  treeList.addEventListener("click", (e) => {
    const path = pathOf(e.target);
    if (path === undefined) return;
    const more = closestFrom(e, ".more");
    if (more) {
      const rect = more.getBoundingClientRect();
      showMenu(path, rect.left, rect.bottom);
      return;
    }
    const row = closestFrom(e, ".noderow");
    if (!row || !closestFrom(e, ".node")) return;
    // Delay the toggle so a double-click does not also expand/collapse twice.
    clearTimeout(clickTimer);
    if (row.dataset.leaf === "1") return; // nothing to expand
    clickTimer = setTimeout(() => toggleNode(path), 220);
  });
  treeList.addEventListener("dblclick", (e) => {
    const path = pathOf(e.target);
    if (path === undefined || !closestFrom(e, ".node")) return;
    clearTimeout(clickTimer);
    launchDefault(path);
  });
  treeList.addEventListener("contextmenu", (e) => {
    const path = pathOf(e.target);
    if (path === undefined) return;
    e.preventDefault();
    clearTimeout(clickTimer);
    showMenu(path, e.clientX, e.clientY);
  });
  let pressTimer = null;
  treeList.addEventListener("pointerdown", (e) => {
    if (e.pointerType !== "touch") return;
    const path = pathOf(e.target);
    if (path === undefined) return;
    const { clientX: x, clientY: y } = e;
    pressTimer = setTimeout(() => {
      clearTimeout(clickTimer);
      showMenu(path, x, y);
    }, 500);
  });
  for (const ev of ["pointerup", "pointercancel", "pointermove"])
    treeList.addEventListener(ev, () => clearTimeout(pressTimer));

  nodes.set("", { open: true, entries: [], loaded: false });
  refreshLaunchers().then(() => {
    renderTree();
    loadNode("");
  });

  pollAgents();
  pollCw();
  pollTerminals();
  setInterval(pollAgents, 3000);
  // The server caches cw and refreshes only when its data is older than the
  // interval, so polling this fast costs nothing extra.
  setInterval(pollCw, 5000);
  setInterval(pollTerminals, 5000);
})();
