// cw cockpit: `claude agents --json` (liveness) joined with the cw feed
// (/api/cw: ticket, stage, lane, PR state, client attention). Background
// sessions attach in xterm.js; terminal-owned ones are view-only.
(() => {
  const token = new URLSearchParams(location.search).get("t") ?? "";
  const q = `t=${encodeURIComponent(token)}`;
  const windowControlsOverlay = navigator.windowControlsOverlay;
  if (windowControlsOverlay?.getTitlebarAreaRect) {
    const updateTitlebarArea = () => {
      const { x, width, height } = windowControlsOverlay.getTitlebarAreaRect();
      document.documentElement.style.setProperty("--titlebar-area-x", `${x}px`);
      document.documentElement.style.setProperty("--titlebar-area-width", `${width}px`);
      document.documentElement.style.setProperty("--titlebar-area-height", `${height}px`);
    };
    updateTitlebarArea();
    windowControlsOverlay.addEventListener("geometrychange", updateTitlebarArea);
  }
  const desktopMenuNav = document.getElementById("desktopmenubar");
  const desktopMenuApi = Reflect.get(window, "CockpitDesktopMenu");
  if (new URLSearchParams(location.search).get("desktopMenus") === "1" && typeof desktopMenuApi?.popup === "function") {
    if (!windowControlsOverlay?.getTitlebarAreaRect)
      document.documentElement.style.setProperty("--titlebar-area-height", "32px");
    document.body.classList.add("desktop-menus");
    desktopMenuNav.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest("button[data-menu]");
      if (!(button instanceof HTMLButtonElement) || !button.dataset.menu) return;
      const rect = button.getBoundingClientRect();
      desktopMenuApi.popup(button.dataset.menu, Math.round(rect.left), Math.round(rect.bottom));
    });
  }
  const listEl = document.getElementById("list");
  const tabsEl = document.getElementById("tabs");
  const panesEl = document.getElementById("panes");
  const emptyEl = document.getElementById("empty");
  const errEl = document.getElementById("err");
  const cwStatusEl = document.getElementById("cwstatus");
  const countEl = document.getElementById("count");
  // A tab holds a layout tree of panes. Leaf = one terminal pane; split = two
  // children and a draggable divider. Every pane owns its own xterm + WebSocket.
  //   pane: {key, kind, sid, label, dir, tab, node, el, dot, labelEl, body, host, banner, term, fit, ro, ws, mounted, closed}
  //   node: {type:"leaf", pane, el, parent} | {type:"split", dir:"row"|"col", ratio, a, b, el, parent}
  const panes = new Map(); // key -> pane (every pane that is in a layout, mounted or not)
  const tabList = []; // {el, main, dot, label, view, root, focus}
  let activeTab = null;
  let agents = [];
  // Restore waits until each source has been ATTEMPTED once (settled), whether or not it
  // succeeded: otherwise a user without `claude` (/api/agents answers 502) never restores
  // or saves a layout. The *Ok flags say which sources can be trusted as "session gone".
  let agentsOk = false;
  let agentsSettled = false;
  let terminalsOk = false;
  let terminalsSettled = false;
  let launchersSettled = false;
  let restored = false;
  let restoreSince = null; // when every source first settled (starts the restore grace period)
  let layoutFrozen = false; // see restoreLayout(): saved panes were skipped, never overwrite storage
  let cw = { ready: false, stale: true, clients: [], sources: {} };
  let terminals = []; // cockpit-hosted tmux sessions
  let lastSignature = "";
  const LAN_TERMINALS_OFF = "terminals are disabled on a LAN bind (COCKPIT_ALLOW_LAN_LAUNCH=1 enables)";

  // Force the next renderList() to rebuild the rail (the active-row highlight or layout changed).
  function invalidateRail() {
    lastSignature = "";
    renderList();
  }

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
  const agentStatus = (a) => {
    const state = stateOf(a);
    return state === "working" || state === "busy" ? "reported busy" : state.replace(/_/g, " ");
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
    // Attachable background sessions that are not an active cw ticket.
    const rest = agents.filter((a) => !linked.has(a.id) && isAttachable(a) && stateOf(a) !== "done");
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

  function renderList() {
    const model = buildModel();
    // Skip the DOM rebuild when nothing visible changed: rebuilding on every
    // poll dropped taps that landed mid-render and reset the scroll position.
    const signature = JSON.stringify([
      agentsOk,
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

    if (nSessions) listEl.append(el("div", "section", "sessions"));
    for (const { cwd, items } of model.sessions) {
      listEl.append(el("div", "group", cwd));
      for (const a of items) {
        const can = isAttachable(a);
        listEl.append(
          row({
            attachKey: can ? a.id : null,
            label: a.name ?? a.id,
            stripe: agentsOk ? dotClass(a) || "idle" : "idle",
            dot: agentsOk ? dotClass(a) : "",
            title: a.name ?? a.id ?? "(unnamed)",
            sub: can ? "" : "terminal-owned · view only",
            badge: [`${can ? "bg" : "tty"} ${agentsOk ? agentStatus(a) : "status unavailable"}`, ""],
            tip: `${can ? "Attach" : "Owned by a terminal session; not attachable from here."} Reported by Claude; usage limits and model progress are not verified.`,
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
    const { kind, id, label } = r.dataset;
    if (kind === "tmux") return openSession({ kind, id, label, dot: "" });
    const a = agents.find((x) => x.id === id);
    if (a && isAttachable(a)) openSession({ kind, id, label, dot: dotClass(a) });
  });

  // Status dot for a pane, from the same lists the rail uses.
  function paneDot(pane) {
    if (pane.kind === "claude") {
      const a = agents.find((x) => x.id === pane.sid);
      return a && agentsOk ? dotClass(a) : "";
    }
    const live = terminals.find((x) => x.name === pane.sid);
    return live?.exited ? "done" : "";
  }

  function updateTabs() {
    for (const p of panes.values()) {
      p.dot.className = `dot ${paneDot(p)}`;
      if (p.serverTab) p.serverTab.dot.className = p.dot.className;
      if (p.serverTab && terminalsOk) {
        const live = terminals.find((x) => x.name === p.sid);
        p.missing = !live;
        p.banner.disabled = !live;
        if (!live) {
          p.banner.textContent =
            "Session ended and is no longer available. Start a new server to run the command again.";
          p.banner.classList.add("show");
        }
        const status = !live
          ? "Session ended"
          : live.exited
            ? `Exited${live.exitCode === null ? "" : ` (${live.exitCode})`}`
            : "Running";
        p.serverTab.label.textContent = `${p.label} · ${status}`;
        p.serverTab.main.title = `${p.label} · ${status}`;
      }
    }
    for (const t of tabList) refreshTab(t);
    refreshTabGroups();
  }

  async function pollAgents() {
    try {
      const r = await fetch(`/api/agents?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      agents = await r.json();
      agentsOk = true;
      agentsSettled = true;
      errEl.textContent = "";
      renderList();
      updateTabs();
      tryRestore();
    } catch (e) {
      agentsOk = false;
      lastSignature = "";
      renderList();
      updateTabs();
      errEl.textContent = `agents poll failed: ${e.message}`;
      agentsSettled = true;
      tryRestore();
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

  // ---------- tabs, panes, split layouts ----------
  const MIN_PANE = 120; // px: the smallest a split child may be dragged to
  const DIVIDER = 8; // px: divider thickness (keep in sync with .divider in index.html)
  const LAYOUT_KEY = "cockpit.layout.v1";
  const RESTORE_GRACE_MS = 15000; // how long restore waits for a failed source to recover

  const paneKey = (kind, sid) => (kind === "tmux" ? `tmux:${sid}` : sid);
  // The rail highlights the session whose pane has focus in the visible tab.
  function activeKey() {
    return activeTab?.focus?.key ?? null;
  }

  function leavesOf(node) {
    return node.type === "leaf" ? [node.pane] : [...leavesOf(node.a), ...leavesOf(node.b)];
  }

  function icon(direction) {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [k, v] of Object.entries({
      viewBox: "0 0 16 16",
      width: "14",
      height: "14",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.5",
      "aria-hidden": "true",
    }))
      svg.setAttribute(k, v);
    const box = document.createElementNS(ns, "rect");
    for (const [k, v] of Object.entries({ x: "1.75", y: "1.75", width: "12.5", height: "12.5" }))
      box.setAttribute(k, v);
    const line = document.createElementNS(ns, "path");
    line.setAttribute("d", direction === "row" ? "M8 2v12" : "M2 8h12");
    svg.append(box, line);
    return svg;
  }

  // Where a session lives, from the lists the rail already polls.
  function dirOf(kind, sid) {
    if (kind === "tmux") return terminals.find((x) => x.name === sid)?.dir ?? "";
    return agents.find((x) => x.id === sid)?.cwd ?? "";
  }

  // Absolute directory -> path relative to the workspace root. "" = the root itself (or an
  // unknown, empty directory); null = a directory that is not under the root and cannot be mapped.
  function relDir(dir) {
    if (!dir) return "";
    // tmux records a session's directory as a realpath; the configured root may be a symlink
    // (or sit under one, as on macOS), so try both forms.
    for (const raw of [launchInfo.rootReal, launchInfo.root]) {
      const root = (raw ?? "").replace(/\/+$/, "");
      if (!root) continue;
      if (dir === root) return "";
      if (dir.startsWith(`${root}/`)) return dir.slice(root.length + 1);
    }
    return null;
  }

  function applyRatio(split) {
    // x1000 so flex-grow values always sum to >= 1 and fill the container.
    split.a.el.style.flex = `${split.ratio * 1000} 1 0px`;
    split.b.el.style.flex = `${(1 - split.ratio) * 1000} 1 0px`;
  }

  function setRatio(split, r) {
    const rect = split.el.getBoundingClientRect();
    const total = (split.dir === "row" ? rect.width : rect.height) - DIVIDER;
    const min = total > 2 * MIN_PANE ? MIN_PANE / total : 0.5;
    split.ratio = Number.isFinite(r) ? Math.min(1 - min, Math.max(min, r)) : 0.5;
    applyRatio(split);
  }

  function wireDivider(split, divider) {
    let dragging = false;
    const move = (e) => {
      const rect = split.el.getBoundingClientRect();
      const horizontal = split.dir === "row";
      const total = (horizontal ? rect.width : rect.height) - DIVIDER;
      const pos = (horizontal ? e.clientX - rect.left : e.clientY - rect.top) - DIVIDER / 2;
      setRatio(split, pos / total);
    };
    divider.addEventListener("pointerdown", (e) => {
      dragging = true;
      divider.classList.add("drag");
      try {
        divider.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic pointer ids cannot be captured; the drag still tracks the divider */
      }
      e.preventDefault();
    });
    divider.addEventListener("pointermove", (e) => {
      if (dragging) move(e);
    });
    const end = () => {
      if (!dragging) return;
      dragging = false;
      divider.classList.remove("drag");
      saveLayout();
    };
    divider.addEventListener("pointerup", end);
    divider.addEventListener("pointercancel", end);
    divider.addEventListener("keydown", (e) => {
      const keys = split.dir === "row" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
      const i = keys.indexOf(e.key);
      if (i < 0) return;
      e.preventDefault();
      setRatio(split, split.ratio + (i === 0 ? -0.03 : 0.03));
      saveLayout();
    });
  }

  function makeSplit(direction, ratio, a, b) {
    const box = el("div", `split ${direction === "row" ? "h" : "v"}`);
    const divider = el("div", `divider ${direction === "row" ? "h" : "v"}`);
    divider.setAttribute("role", "separator");
    divider.setAttribute("aria-orientation", direction === "row" ? "vertical" : "horizontal");
    divider.setAttribute("aria-label", "resize panes");
    divider.title = "drag to resize";
    divider.tabIndex = 0;
    const split = {
      type: "split",
      dir: direction,
      ratio: Math.min(0.95, Math.max(0.05, ratio)),
      a,
      b,
      el: box,
      parent: null,
    };
    a.parent = split;
    b.parent = split;
    box.append(a.el, divider, b.el);
    applyRatio(split);
    wireDivider(split, divider);
    return split;
  }

  function connect(pane) {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const dims = `rows=${pane.term.rows}&cols=${pane.term.cols}`;
    const ws = new WebSocket(
      `${proto}://${location.host}/pty?kind=${pane.kind}&id=${encodeURIComponent(pane.sid)}&${dims}&${q}`,
    );
    ws.binaryType = "arraybuffer";
    // A reattach replaces the socket. Swap first, then close the old one; every listener
    // ignores a socket that is no longer pane.ws, so the old socket's "close" cannot paint
    // "connection closed" over the live session and two sockets never write into one terminal.
    const prev = pane.ws;
    pane.ws = ws;
    prev?.close();
    pane.banner.classList.remove("show");
    ws.addEventListener("message", (ev) => {
      if (pane.closed || pane.ws !== ws) return;
      if (typeof ev.data === "string") {
        const msg = JSON.parse(ev.data);
        if (msg.type === "exit") {
          pane.banner.textContent = `detached (exit ${msg.code}). Tap here to reattach.${msg.stderr ? ` ${msg.stderr}` : ""}`;
          pane.banner.classList.add("show");
        }
        return;
      }
      pane.term.write(new Uint8Array(ev.data));
    });
    ws.addEventListener("close", () => {
      if (pane.ws !== ws) return;
      if (!pane.closed && !pane.banner.classList.contains("show")) {
        pane.banner.textContent = "connection closed. Tap here to reattach.";
        pane.banner.classList.add("show");
      }
    });
  }

  // Open xterm + attach once the pane has a real size (a pane in a background
  // tab has none until that tab is shown, so its terminal is created lazily).
  function mountPane(pane) {
    pane.mounted = true;
    pane.term.open(pane.host);
    // WebGL renderer: the default DOM renderer chokes on a TUI that redraws
    // constantly, worst on phones. Fall back silently if the GPU says no.
    try {
      const gl = new WebglAddon.WebglAddon();
      gl.onContextLoss(() => gl.dispose());
      pane.term.loadAddon(gl);
    } catch {
      /* stay on the DOM renderer */
    }
    pane.fit.fit();
    pane.term.textarea?.addEventListener("focus", () => focusPane(pane, false));
    connect(pane);
    if (pane.tab === activeTab && pane.tab?.focus === pane) pane.term.focus();
    if (pane.server && pane.focusWhenMounted && serverDrawer.open && serverFocus === pane) {
      pane.focusWhenMounted = false;
      pane.term.focus();
    }
  }

  /** @param {{ kind: string, id: string, label?: string, dot?: string, dir?: string }} spec */
  function createPane({ kind, id, label, dot, dir }) {
    const key = paneKey(kind, id);
    const labelText = label ?? id;
    const root = el("div", "pane");
    root.setAttribute("role", "group");
    root.setAttribute("aria-label", labelText);
    const head = el("div", "phead");
    const dotEl = el("span", `dot ${dot ?? ""}`);
    const labelEl = el("span", "plabel", labelText);
    const mkBtn = (cls, aria, title, content) => {
      const b = el("button", `pbtn ${cls}`);
      b.type = "button";
      b.setAttribute("aria-label", aria);
      b.title = title;
      b.append(content);
      return b;
    };
    const splitR = mkBtn(
      "splitbtn",
      "split right",
      "Split right: new terminal in this directory (shift-click, right-click or long-press to choose a launcher)",
      icon("row"),
    );
    const splitD = mkBtn(
      "splitbtn",
      "split down",
      "Split down: new terminal in this directory (shift-click, right-click or long-press to choose a launcher)",
      icon("col"),
    );
    const closeBtn = mkBtn("pclose", "close pane", "Close pane (detach only: the session keeps running)", "×");
    head.append(dotEl, labelEl, splitR, splitD, closeBtn);
    const body = el("div", "pbody");
    const host = el("div", "phost");
    const banner = el("button", "banner");
    banner.type = "button";
    body.append(host, banner);
    root.append(head, body);

    const cs = getComputedStyle(document.documentElement);
    const term = new Terminal({
      fontFamily: "ui-monospace, 'DejaVu Sans Mono', monospace",
      fontSize: 15,
      cursorBlink: true,
      scrollback: 5000,
      theme: {
        background: cs.getPropertyValue("--term-bg").trim(),
        foreground: cs.getPropertyValue("--term-fg").trim(),
      },
    });
    const fit = new FitAddon.FitAddon();
    term.loadAddon(fit);
    const copySelection = () => {
      const text = term.getSelection();
      if (text) void navigator.clipboard.writeText(text).catch((err) => reportError(`Copy failed: ${err.message}`));
    };
    term.attachCustomKeyEventHandler((event) => {
      if (event.key.toLowerCase() === "c" && ((event.ctrlKey && event.shiftKey) || event.metaKey)) {
        if (event.type === "keydown") copySelection();
        return false;
      }
      return true;
    });

    const pane = {
      key,
      kind,
      sid: id,
      label: labelText,
      dir: dir ?? dirOf(kind, id),
      tab: null,
      node: null,
      el: root,
      dot: dotEl,
      labelEl,
      body,
      host,
      banner,
      term,
      fit,
      ro: null,
      ws: null,
      mounted: false,
      closed: false,
    };
    pane.node = { type: "leaf", pane, el: root, parent: null };
    panes.set(key, pane);
    labelEl.title = pane.dir ? shortCwd(pane.dir) : labelText;

    term.onData(
      (data) => pane.ws?.readyState === WebSocket.OPEN && pane.ws.send(JSON.stringify({ type: "input", data })),
    );
    term.onResize(
      ({ rows, cols }) =>
        pane.ws?.readyState === WebSocket.OPEN && pane.ws.send(JSON.stringify({ type: "resize", rows, cols })),
    );
    // One observer per pane: divider drags, window resizes and tab switches all land here.
    pane.ro = new ResizeObserver(() => {
      if (pane.closed || !body.clientWidth || !body.clientHeight) return;
      if (pane.mounted) pane.fit.fit();
      else mountPane(pane);
    });
    pane.ro.observe(body);

    root.addEventListener("pointerdown", () => focusPane(pane), true);
    banner.addEventListener("click", () => {
      if (!pane.missing) connect(pane);
    });
    closeBtn.addEventListener("click", () => removePane(pane));
    wireSplitButton(splitR, pane, "row");
    wireSplitButton(splitD, pane, "col");
    return pane;
  }

  function markFocus(tab) {
    for (const p of leavesOf(tab.root)) p.el.classList.toggle("focused", p === tab.focus);
  }

  function refreshTab(tab) {
    const ls = leavesOf(tab.root);
    const lead = tab.focus ?? ls[0];
    tab.label.textContent = ls.length > 1 ? `${lead.label} +${ls.length - 1}` : lead.label;
    tab.dot.className = lead.dot.className;
    tab.x.setAttribute("aria-label", `detach tab ${lead.label}`);
    tab.main.title = [...new Set(ls.map((p) => p.dir || "Unknown location"))].join("\n");
  }

  function focusPane(pane, focusTerm = true) {
    if (pane.server) {
      serverFocus = pane;
      saveServers();
      if (focusTerm && pane.mounted) pane.term.focus();
      else if (focusTerm) pane.focusWhenMounted = true;
      return;
    }
    const tab = pane.tab;
    if (!tab || pane.closed) return;
    const changed = tab.focus !== pane;
    tab.focus = pane;
    if (changed) markFocus(tab);
    if (focusTerm && tab === activeTab && pane.mounted) pane.term.focus();
    if (changed) {
      refreshTab(tab);
      invalidateRail(); // active row highlight changed
      saveLayout();
    }
  }

  function activateTab(tab, reveal = true) {
    if (tab && reveal && collapsedGroups.delete(workspaceOf(tab)))
      store.set("cockpit.tabgroups.collapsed", JSON.stringify([...collapsedGroups]));
    activeTab = tab;
    for (const t of tabList) {
      const on = t === tab;
      t.el.classList.toggle("active", on);
      t.main.setAttribute("aria-selected", String(on));
      t.view.classList.toggle("active", on);
    }
    emptyEl.style.display = tabList.length ? "none" : "";
    refreshTabGroups();
    if (tab) {
      (tab.el.hidden ? tabGroups.get(workspaceOf(tab))?.button : tab.el)?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
      focusPane(tab.focus);
    }
    invalidateRail();
    saveLayout();
  }

  // Tab = one bordered box holding two real buttons: select and close.
  function createTab(root, focus) {
    const box = el("div", "tab");
    box.setAttribute("role", "presentation");
    const main = el("button", "tabmain");
    main.type = "button";
    main.setAttribute("role", "tab");
    const dot = el("span", "dot");
    const label = el("span");
    main.append(dot, label);
    const x = el("button", "x", "×");
    x.type = "button";
    box.append(main, x);
    const view = el("div", "tabview");
    root.el.style.flex = "1 1 0px";
    view.append(root.el);
    const tab = { el: box, main, dot, label, x, view, root, focus };
    for (const p of leavesOf(root)) p.tab = tab;
    main.addEventListener("click", () => activateTab(tab));
    x.addEventListener("click", () => closeTab(tab));
    tabsEl.append(box);
    panesEl.append(view);
    tabList.push(tab);
    markFocus(tab);
    refreshTab(tab);
    return tab;
  }

  // Idempotent: removePane disposes a pane and closeTab then disposes every leaf again.
  function disposePane(pane) {
    if (pane.closed) return;
    pane.closed = true;
    pane.ro?.disconnect();
    pane.ws?.close();
    pane.term.dispose();
    panes.delete(pane.key);
  }

  function closeTab(tab) {
    for (const p of leavesOf(tab.root)) disposePane(p);
    tab.el.remove();
    tab.view.remove();
    const i = tabList.indexOf(tab);
    tabList.splice(i, 1);
    if (activeTab === tab) activateTab(tabList[Math.min(i, tabList.length - 1)] ?? null);
    else saveLayout();
    refreshTabGroups();
  }

  // Detach one pane: close its socket, dispose its terminal, let the sibling
  // take the space. Never kills the tmux session behind it.
  function removePane(pane) {
    if (pane.server) {
      const next = serverPanes().find((p) => p !== pane);
      disposePane(pane);
      pane.el.remove();
      pane.serverTab.el.remove();
      serverFocus = next ?? null;
      saveServers();
      renderServers();
      (next?.serverTab.main ?? document.getElementById("servernew")).focus();
      return;
    }
    const tab = pane.tab;
    const node = pane.node;
    const parent = node.parent;
    disposePane(pane);
    if (!tab) return;
    if (!parent) return closeTab(tab);
    const sibling = parent.a === node ? parent.b : parent.a;
    const grand = parent.parent;
    sibling.parent = grand;
    parent.el.replaceWith(sibling.el);
    if (grand) {
      if (grand.a === parent) grand.a = sibling;
      else grand.b = sibling;
      applyRatio(grand);
    } else {
      tab.root = sibling;
      sibling.el.style.flex = "1 1 0px";
    }
    if (tab.focus === pane) tab.focus = leavesOf(sibling)[0];
    markFocus(tab);
    refreshTab(tab);
    if (tab === activeTab && tab.focus.mounted) tab.focus.term.focus();
    invalidateRail();
    saveLayout();
  }

  function insertSplit(target, fresh, direction) {
    const tab = target.tab;
    const tnode = target.node;
    const parent = tnode.parent;
    const marker = document.createElement("div");
    tnode.el.replaceWith(marker);
    const split = makeSplit(direction, 0.5, tnode, fresh.node);
    marker.replaceWith(split.el);
    split.parent = parent;
    if (parent) {
      if (parent.a === tnode) parent.a = split;
      else parent.b = split;
      applyRatio(parent);
    } else {
      tab.root = split;
      split.el.style.flex = "1 1 0px";
    }
    fresh.tab = tab;
    refreshTab(tab);
  }

  // Every way of opening a session (rail, tree launch, + button) lands here.
  // A session already on screen gets its pane focused instead of a second attach.
  /** @param {{ kind: string, id: string, label?: string, dot?: string, dir?: string }} spec */
  function openSession({ kind, id, label, dot, dir }) {
    const existing = panes.get(paneKey(kind, id));
    if (existing?.server) {
      serverDrawer.open = true;
      serverFocus = existing;
      renderServers();
      focusPane(existing);
      return existing;
    }
    if (kind === "tmux" && terminals.some((t) => t.name === id && t.purpose === "server")) {
      serverDrawer.open = true;
      const pane = addServer(id, label ?? id);
      saveServers();
      focusPane(pane);
      return pane;
    }
    if (existing?.tab) {
      activateTab(existing.tab);
      focusPane(existing);
      return existing;
    }
    const pane = createPane({ kind, id, label, dot, dir });
    activateTab(createTab(pane.node, pane));
    return pane;
  }

  // ---------- layout persistence ----------
  function serializeNode(node) {
    if (node.type === "leaf") return { t: "p", k: node.pane.kind, id: node.pane.sid, label: node.pane.label };
    return { t: "s", d: node.dir, r: node.ratio, a: serializeNode(node.a), b: serializeNode(node.b) };
  }

  function saveLayout() {
    if (!restored || layoutFrozen) return; // pre-restore state and a reduced restored layout must not overwrite the saved one
    store.set(
      LAYOUT_KEY,
      JSON.stringify({
        v: 1,
        active: tabList.indexOf(activeTab),
        tabs: tabList.map((t) => ({ focus: t.focus?.key ?? null, root: serializeNode(t.root) })),
      }),
    );
  }

  // Defensive shape check: anything malformed anywhere in a tab drops that tab.
  function cleanSpec(raw, depth = 0) {
    if (!raw || typeof raw !== "object" || depth > 12) return null;
    if (raw.t === "p") {
      if ((raw.k !== "claude" && raw.k !== "tmux") || typeof raw.id !== "string" || !raw.id) return null;
      return { t: "p", k: raw.k, id: raw.id, label: typeof raw.label === "string" ? raw.label : raw.id };
    }
    if (raw.t === "s") {
      if ((raw.d !== "row" && raw.d !== "col") || typeof raw.r !== "number" || !Number.isFinite(raw.r)) return null;
      const a = cleanSpec(raw.a, depth + 1);
      const b = cleanSpec(raw.b, depth + 1);
      return a && b ? { t: "s", d: raw.d, r: raw.r, a, b } : null;
    }
    return null;
  }

  // Sources a saved layout leaf can be missing because of, not because its session ended.
  // Filled while restoring: a leaf whose source is down is "skipped", a leaf whose source is up
  // but whose session is absent is "gone" (correctly pruned).
  const unavailable = new Set();
  const built = []; // panes created by the restore in progress, for cleanup if it throws

  // The live session behind a saved pane, or null when it is gone, or when its source cannot be
  // trusted right now (agents failed, terminals failed, or terminals are off on a LAN bind where
  // /api/terminals answers an empty list): then it is recorded in `unavailable` instead.
  function liveSpec(kind, sid, savedLabel) {
    if (kind === "tmux") {
      if (!terminalsOk || !launchInfo.shellAccess) {
        unavailable.add("terminals");
        return null;
      }
      const term = terminals.find((x) => x.name === sid);
      return term && term.purpose !== "server" ? { kind, id: sid, label: term.label, dir: term.dir, dot: "" } : null;
    }
    if (!agentsOk) {
      unavailable.add("agents");
      return null;
    }
    const a = agents.find((x) => x.id === sid);
    return a && isAttachable(a) ? { kind, id: sid, label: savedLabel, dot: dotClass(a) } : null;
  }

  // Build nodes from a validated spec, skipping dead sessions and collapsing their splits.
  function buildSpec(spec) {
    if (spec.t === "p") {
      const live = liveSpec(spec.k, spec.id, spec.label);
      if (!live || panes.has(paneKey(live.kind, live.id))) return null;
      const pane = createPane(live);
      built.push(pane);
      return pane.node;
    }
    const a = buildSpec(spec.a);
    const b = buildSpec(spec.b);
    if (!a || !b) return a ?? b;
    return makeSplit(spec.d, spec.r, a, b);
  }

  // The saved layout as {active, tabs:[{spec, focus}]}; malformed tabs are dropped.
  function readSaved() {
    let saved = null;
    try {
      saved = JSON.parse(store.get(LAYOUT_KEY) ?? "null");
    } catch {
      saved = null;
    }
    if (saved?.v !== 1 || !Array.isArray(saved.tabs)) return { active: -1, tabs: [] };
    const tabs = saved.tabs.map((t) => ({ spec: cleanSpec(t?.root), focus: t?.focus }));
    return { active: saved.active, tabs };
  }

  const specLeaves = (spec) => (spec.t === "p" ? [spec] : [...specLeaves(spec.a), ...specLeaves(spec.b)]);

  // True when the source behind a saved leaf kind has an answer we can act on: agents answered
  // OK, or terminals answered OK / are permanently off on this bind (waiting would not help).
  const sourceDecided = (kind) => (kind === "tmux" ? terminalsOk || !launchInfo.shellAccess : agentsOk);

  function restoreLayout(saved) {
    unavailable.clear();
    built.length = 0;
    let wanted = null;
    try {
      for (const [i, { spec, focus }] of saved.tabs.entries()) {
        const root = spec ? buildSpec(spec) : null;
        if (!root) continue;
        const ls = leavesOf(root);
        const tab = createTab(root, ls.find((p) => p.key === focus) ?? ls[0]);
        if (i === saved.active) wanted = tab;
      }
    } catch (e) {
      // No half-built tab: dispose panes that never reached a tab. The layout is then partial,
      // so freeze saving rather than overwrite the stored one with it.
      for (const p of built) if (!p.tab) disposePane(p);
      layoutFrozen = true;
      throw e;
    }
    if (unavailable.size) {
      // FREEZE: some saved panes were skipped because their SOURCE was down (not because the
      // session ended). saveLayout() serializes only the live tabs, so the first click would
      // erase those panes from storage for good, and a tab whose panes were all skipped would
      // vanish. While frozen the stored layout is never rewritten, so the next launch (with
      // the source back) restores everything. Do not remove this as "dead weight".
      layoutFrozen = true;
      const down = [...unavailable].join(" and ");
      reportError(
        `some saved panes could not be restored because ${down} ${unavailable.size > 1 ? "are" : "is"} unavailable; layout changes are not saved this session`,
      );
    }
    if (!activeTab) activateTab(wanted ?? tabList[0] ?? null, false);
  }

  // Restore once every source has been attempted (settled) AND every source the saved layout
  // uses has answered OK, or RESTORE_GRACE_MS has passed since then (a source that failed once
  // and recovers on the next poll is therefore still restored). A source the layout does not
  // use never delays anything. `restored` flips only AFTER restoreLayout(), so the
  // activateTab() calls inside it cannot save; the finally keeps a throw from retrying on
  // every later poll.
  function tryRestore() {
    if (restored || !agentsSettled || !terminalsSettled || !launchersSettled) return;
    restoreSince ??= Date.now();
    const saved = readSaved();
    const kinds = new Set(saved.tabs.flatMap((t) => (t.spec ? specLeaves(t.spec).map((l) => l.k) : [])));
    if (![...kinds].every(sourceDecided) && Date.now() - restoreSince < RESTORE_GRACE_MS) return;
    try {
      restoreLayout(saved);
    } finally {
      restored = true;
      refreshTabGroups();
    }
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
    const p = serverDrawer.open && serverFocus?.el.contains(document.activeElement) ? serverFocus : activeTab?.focus;
    if (p?.ws?.readyState === WebSocket.OPEN) {
      p.ws.send(JSON.stringify({ type: "input", data: KEYS[btn.dataset.k] }));
    }
  });

  // ---------- cockpit-hosted terminals ----------
  async function pollTerminals() {
    try {
      const r = await fetch(`/api/terminals?${q}`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      terminals = (await r.json()).terminals ?? [];
      terminalsOk = true;
      terminalsSettled = true;
      updateTreeTerminalCounts();
      restoreServers();
      renderList();
      updateTabs();
      tryRestore();
    } catch {
      // next poll; but the first attempt settling (even failed) lets restore proceed
      terminalsOk = false;
      terminalsSettled = true;
      updateTreeTerminalCounts();
      refreshTabGroups();
      tryRestore();
    }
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
  // Server views share the existing PTY implementation but stay outside the work tabs.
  const serverDrawer = /** @type {HTMLDetailsElement} */ (document.getElementById("servers"));
  const serverTabs = document.getElementById("servertabs");
  const serverViews = document.getElementById("serverviews");
  const serverMessage = document.getElementById("servermessage");
  const serverStart = /** @type {HTMLSelectElement} */ (document.getElementById("servernew"));
  let serverFocus = null;
  let serversRestored = false;
  let serverLaunching = false;
  let serverInfo = { servers: [], shellAccess: true, warnings: [] };
  const serverPanes = () => [...panes.values()].filter((p) => p.server);
  function saveServers() {
    store.set("cockpit.servers", JSON.stringify(serverPanes().map((p) => ({ id: p.sid, label: p.label }))));
    store.set("cockpit.servers.active", serverFocus?.sid ?? "");
  }
  function selectServer(pane, focusTab = false) {
    serverFocus = pane;
    pane.focusWhenMounted = false;
    renderServers();
    saveServers();
    if (focusTab) pane.serverTab.main.focus();
  }
  function serverStatus(text) {
    serverMessage.textContent = text;
    serverMessage.hidden = !text;
  }
  function renderServers() {
    const items = serverPanes();
    for (const p of items) {
      const selected = p === serverFocus;
      p.el.hidden = !selected;
      p.el.classList.toggle("focused", selected);
      p.serverTab.el.classList.toggle("active", selected);
      p.serverTab.main.setAttribute("aria-selected", String(selected));
      p.serverTab.main.tabIndex = selected ? 0 : -1;
    }
    serverViews.hidden = !items.length;
  }
  function addServer(id, label) {
    const existing = panes.get(paneKey("tmux", id));
    if (existing) return existing;
    const pane = createPane({ kind: "tmux", id, label, dot: "" });
    pane.server = true;
    const box = el("div", "tab");
    box.setAttribute("role", "presentation");
    const main = el("button", "tabmain");
    main.type = "button";
    main.setAttribute("role", "tab");
    main.id = `server-tab-${id}`;
    pane.el.id = `server-view-${id}`;
    main.setAttribute("aria-controls", pane.el.id);
    main.title = label;
    const dot = el("span", pane.dot.className);
    const tabLabel = el("span", "", label);
    main.append(dot, tabLabel);
    const close = el("button", "x", "×");
    close.type = "button";
    close.setAttribute("aria-label", `Close server view ${label}`);
    close.title = "Detach view; command keeps running";
    close.addEventListener("click", () => removePane(pane));
    main.addEventListener("click", () => selectServer(pane));
    main.addEventListener("keydown", (e) => {
      const items = serverPanes();
      let index = items.indexOf(pane);
      if (e.key === "ArrowRight") index = (index + 1) % items.length;
      else if (e.key === "ArrowLeft") index = (index + items.length - 1) % items.length;
      else if (e.key === "Home") index = 0;
      else if (e.key === "End") index = items.length - 1;
      else return;
      e.preventDefault();
      selectServer(items[index], true);
    });
    box.append(main, close);
    pane.serverTab = { el: box, main, dot, label: tabLabel };
    pane.el.setAttribute("role", "tabpanel");
    pane.el.setAttribute("aria-labelledby", main.id);
    serverTabs.append(box);
    serverFocus = pane;
    serverViews.append(pane.el);
    serverStatus("");
    renderServers();
    return pane;
  }
  function restoreServers() {
    if (serversRestored) return;
    serversRestored = true;
    try {
      const saved = JSON.parse(store.get("cockpit.servers") ?? "[]");
      if (Array.isArray(saved)) {
        for (const spec of saved) {
          if (typeof spec?.id !== "string" || panes.has(paneKey("tmux", spec.id))) continue;
          const live = terminals.find((t) => t.name === spec.id && t.purpose === "server");
          if (live) addServer(live.name, live.label);
        }
      }
      const active = panes.get(paneKey("tmux", store.get("cockpit.servers.active")));
      if (active?.server) serverFocus = active;
    } catch {
      /* Invalid saved views do not prevent starting a configured server. */
    }
    renderServers();
  }
  async function refreshServerCommands() {
    try {
      const response = await fetch(`/api/servers?${q}`);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      serverInfo = await response.json();
      serverStart.replaceChildren(new Option("Start server…", ""));
      for (const spec of serverInfo.servers) {
        const option = new Option(`${spec.label}${spec.available ? "" : " (unavailable)"}`, spec.id);
        option.disabled = !spec.available || !serverInfo.shellAccess;
        serverStart.append(option);
      }
      serverStart.disabled = !serverInfo.shellAccess || !serverInfo.servers.length;
      if (!serverInfo.shellAccess) serverStatus(LAN_TERMINALS_OFF);
      else if (serverInfo.warnings?.length) serverStatus(serverInfo.warnings.join(" · "));
      else if (!serverInfo.servers.length)
        serverStatus("No server commands configured. Use Edit server commands to add them.");
      else if (!serverPanes().length)
        serverStatus("Choose Start server to run a configured command. Collapsing keeps commands running.");
      else serverStatus("");
    } catch (err) {
      serverStart.replaceChildren(new Option("Retry loading server commands…", ""), new Option("Retry", "__retry"));
      serverStatus(`Server commands unavailable: ${err.message}. Choose Retry to load them again.`);
      serverStart.disabled = false;
    }
  }
  async function startServer(id) {
    if (serverLaunching) return;
    serverLaunching = true;
    serverStart.value = "";
    serverStart.disabled = true;
    serverStatus("Starting server…");
    try {
      const response = await fetch(`/api/servers/launch?${q}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ server: id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
      const pane = addServer(body.name, body.label);
      saveServers();
      await pollTerminals();
      focusPane(pane);
    } catch (err) {
      serverStatus(`Start failed: ${err.message}. Try Start server again.`);
      serverStart.focus();
    } finally {
      serverLaunching = false;
      serverStart.disabled = false;
    }
  }
  serverDrawer.open = store.get("cockpit.servers.open") === "1";
  serverDrawer.addEventListener("toggle", () => store.set("cockpit.servers.open", serverDrawer.open ? "1" : "0"));
  serverStart.addEventListener("change", () => {
    const id = serverStart.value;
    if (id === "__retry") void refreshServerCommands();
    else if (id) void startServer(id);
  });
  document
    .getElementById("serverconfig")
    .addEventListener("click", () => Reflect.get(window, "CockpitServerConfigEditor")?.open());
  window.addEventListener("cockpit:server-config-saved", () => void refreshServerCommands());
  renderServers();
  refreshServerCommands();
  function applyCollapsed(collapsed) {
    document.body.classList.toggle("tree-collapsed", collapsed);
    store.set("cockpit.tree.collapsed", collapsed ? "1" : "0");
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
      else if (!launchInfo.shellAccess) setTreeMsg(LAN_TERMINALS_OFF);
    } catch (e) {
      setTreeMsg(`launchers: ${e.message}`, true);
    } finally {
      launchersSettled = true;
      tryRestore();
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

  // Use the complete terminal feed: descendants need not have been loaded in the tree.
  function directoryTerminals(path) {
    return terminals.filter((term) => {
      if (term.purpose === "server") return false;
      const relative = relDir(term.dir);
      return relative !== null && (!path || relative === path || relative.startsWith(`${path}/`));
    });
  }

  function updateTreeTerminalCounts() {
    for (const row of treeList.querySelectorAll(".noderow")) {
      const path = row.getAttribute("data-path");
      const sessions = directoryTerminals(path);
      const count = row.querySelector(".terminal-count");
      if (!(count instanceof HTMLElement)) continue;
      const exited = sessions.filter((t) => t.exited).length;
      const description = `${sessions.length} ${sessions.length === 1 ? "terminal" : "terminals"} in this directory and subdirectories${exited ? `, ${exited} exited with retained output` : ""}`;
      count.hidden = !sessions.length && path !== "";
      count.textContent = terminalsOk ? String(sessions.length) : terminalsSettled ? "?" : "…";
      count.title = terminalsOk
        ? description
        : `Terminal counts ${terminalsSettled ? "unavailable" : "loading"}${sessions.length ? `; last known: ${description}` : ""}`;
      row
        .querySelector(".node")
        ?.setAttribute("aria-label", `${row.querySelector(".nname")?.textContent}, ${count.title}`);
    }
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
    main.setAttribute("aria-level", String(depth + 1));
    if (children) main.setAttribute("aria-expanded", String(!!n?.open));
    main.title = "click to expand, double-click to launch the default, ⋯ for more";
    main.append(el("span", "caret", children ? (n?.open ? "▾" : "▸") : "·"), el("span", "nname", name));
    if (git) main.append(el("span", "tag", "git"));
    const count = el("span", "tag terminal-count");
    count.setAttribute("aria-hidden", "true");
    main.append(count);
    const more = el("button", "more", "⋯");
    more.type = "button";
    more.setAttribute("aria-label", `Sessions and launchers in ${name}`);
    more.title = "Sessions and launchers…";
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
    updateTreeTerminalCounts();
    treeList.scrollTop = scroll;
  }

  // -- launcher menu: one box shared by the tree, the split buttons and the + button --
  let menuCtx = null; // {title, onPick, treePath}
  function closeMenu(restoreFocus = false) {
    if (menuEl.hidden) return;
    const previousPath = menuPath;
    menuEl.hidden = true;
    menuPath = null;
    menuCtx = null;
    renderTree();
    if (restoreFocus === true && previousPath !== null) {
      const row = [...treeList.querySelectorAll(".noderow")].find((r) => r.getAttribute("data-path") === previousPath);
      const button = row?.querySelector(".more");
      if (button instanceof HTMLElement) button.focus();
    }
  }

  // Config editor lives in public/config-dialog.js; a no-op until it has loaded.
  function openConfigEditor() {
    const editor = Reflect.get(window, "CockpitConfigEditor");
    editor?.open?.();
  }

  /**
   * @param {{ title: string, x: number, y: number, onPick: (launcherId: string) => void, treePath?: string | null }} spec
   */
  async function showLauncherMenu({ title, x, y, onPick, treePath = null }) {
    const ctx = { title, onPick, treePath };
    menuCtx = ctx;
    menuPath = treePath;
    const draw = () => {
      menuEl.replaceChildren();
      menuEl.append(el("div", "menuhead", title));
      if (treePath !== null && launchInfo.shellAccess) {
        menuEl.append(el("div", "section", "Existing terminals"));
        if (!terminalsOk) {
          menuEl.append(
            el("div", "menunote", terminalsSettled ? "Terminal list unavailable. Retrying…" : "Loading terminals…"),
          );
        } else {
          const sessions = directoryTerminals(treePath);
          if (!sessions.length)
            menuEl.append(el("div", "menunote", "No terminals in this directory or its subdirectories."));
          for (const term of sessions) {
            const button = el("button", "session-action");
            button.type = "button";
            button.setAttribute("role", "menuitem");
            button.dataset.session = term.name;
            button.title = `${term.label} · ${term.dir}`;
            const shown = panes.has(paneKey("tmux", term.name));
            const text = el("span", "rowtext");
            text.append(el("span", "", `${term.exited ? "View output:" : shown ? "Show" : "Reattach"} ${term.label}`));
            text.append(el("span", "hint", relDir(term.dir) || launchRoot));
            button.append(text, el("span", "hint2", term.exited ? "exited" : shown ? "open" : "detached"));
            button.addEventListener("click", () => {
              const live = terminals.find((t) => t.name === term.name && t.purpose !== "server");
              closeMenu();
              if (!terminalsOk || !live)
                return reportError(
                  "Terminal is no longer available. Open the directory menu again after the next refresh.",
                );
              openSession({
                kind: "tmux",
                id: live.name,
                label: live.label,
                dir: live.dir,
                dot: live.exited ? "done" : "",
              });
            });
            menuEl.append(button);
          }
        }
        menuEl.append(el("div", "section", "Start new session"));
      }
      if (!launchInfo.shellAccess) {
        menuEl.append(el("div", "menunote", "Terminals are disabled while the server is bound to a LAN address."));
      } else {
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
            onPick(l.id);
          });
          menuEl.append(b);
        }
      }
      const edit = el("button", "menuedit");
      edit.type = "button";
      edit.setAttribute("role", "menuitem");
      edit.append(el("span", "", "Edit launchers…"));
      edit.addEventListener("click", () => {
        closeMenu();
        openConfigEditor();
      });
      menuEl.append(edit);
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
    const previousLaunchers = JSON.stringify(launchInfo);
    refreshLaunchers().then(() => {
      if (menuCtx !== ctx || menuEl.hidden || JSON.stringify(launchInfo) === previousLaunchers) return;
      const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.session : null;
      draw();
      const target = focused
        ? [...menuEl.querySelectorAll("button")].find((b) => b.dataset.session === focused)
        : menuEl.querySelector("button:not(:disabled)");
      if (target instanceof HTMLElement) target.focus();
    });
  }

  function showMenu(path, x, y) {
    return showLauncherMenu({
      title: path || launchRoot,
      x,
      y,
      treePath: path,
      onPick: (launcherId) => launch(path, launcherId),
    });
  }
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (
        !menuEl.hidden &&
        !(e.target instanceof Node && menuEl.contains(e.target)) &&
        !closestFrom(e, ".more, .splitbtn, #addtab")
      )
        closeMenu();
    },
    true,
  );
  document.addEventListener("keydown", (e) => {
    if (!menuEl.hidden && menuEl.contains(document.activeElement)) {
      const items = [...menuEl.querySelectorAll("button:not(:disabled)")];
      const index = items.indexOf(document.activeElement);
      let next = index;
      if (e.key === "ArrowDown") next = (index + 1) % items.length;
      else if (e.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
      else if (e.key === "Home") next = 0;
      else if (e.key === "End") next = items.length - 1;
      const target = items[next];
      if (next !== index && target instanceof HTMLElement) {
        e.preventDefault();
        target.focus();
      }
    }
    if (e.key === "Escape" && !menuEl.hidden) {
      e.preventDefault();
      closeMenu(true);
    }
  });
  addEventListener("blur", () => closeMenu());
  addEventListener("resize", () => closeMenu());

  // -- launching --
  // Launch errors go where the tree reports them; if the tree is collapsed the
  // rail's error line shows them too (it clears on the next agents poll).
  function reportError(message) {
    setTreeMsg(message, true);
    if (document.body.classList.contains("tree-collapsed")) errEl.textContent = message;
  }

  async function requestLaunch(path, launcherId) {
    const r = await fetch(`/api/launch?${q}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path, launcher: launcherId }),
    });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error ?? `HTTP ${r.status}`);
    return body;
  }

  // Launch in a workspace directory and open the new session in its own tab.
  async function launch(path, launcherId) {
    setTreeMsg(`launching in ${path || launchRoot}…`);
    try {
      const body = await requestLaunch(path, launcherId);
      setTreeMsg("");
      await pollTerminals();
      openSession({ kind: "tmux", id: body.name, label: body.label, dot: "" });
    } catch (e) {
      reportError(e.message);
    }
  }
  function launchDefault(path) {
    if (!launchInfo.shellAccess) return setTreeMsg(LAN_TERMINALS_OFF, true);
    if (!launchInfo.default) return setTreeMsg("no default launcher configured", true);
    launch(path, launchInfo.default);
  }

  // -- split a pane: new session in the same directory, as a sibling in the layout --
  // A plain login shell: the preset with id "terminal" if it is a shell, else the first shell
  // preset. Never falls back to the config default (that may be an agent such as claude).
  const quickLauncher = () => {
    const shells = launchInfo.launchers.filter((l) => l.shell === true);
    return (shells.find((l) => l.id === "terminal") ?? shells[0])?.id ?? null;
  };

  async function splitPane(pane, direction, launcherId) {
    if (!launchInfo.shellAccess) return reportError(LAN_TERMINALS_OFF);
    const id = launcherId ?? quickLauncher();
    if (!id) return reportError("no plain terminal preset; add one with command null in Edit launchers");
    const mapped = relDir(pane.dir);
    const path = mapped ?? "";
    // "Same directory" cannot be honored for a directory outside the root: say so, launch in the root.
    const notice = mapped === null ? `${shortCwd(pane.dir)} is outside the workspace root; opened in the root` : "";
    setTreeMsg(notice || `splitting in ${path || launchRoot}…`);
    try {
      const body = await requestLaunch(path, id);
      if (notice) reportError(notice);
      else setTreeMsg("");
      await pollTerminals();
      const spec = { kind: "tmux", id: body.name, label: body.label, dot: "" };
      if (pane.closed || !pane.tab) return openSession(spec); // the source pane went away meanwhile
      const fresh = panes.get(paneKey(spec.kind, spec.id)) ?? createPane(spec);
      if (!fresh.tab) insertSplit(pane, fresh, direction);
      focusPane(fresh);
      saveLayout();
    } catch (e) {
      reportError(e.message);
    }
  }

  function chooseLauncherFor(pane, direction, anchor) {
    const rect = anchor.getBoundingClientRect();
    showLauncherMenu({
      title: `split ${direction === "row" ? "right" : "down"} · ${relDir(pane.dir) || launchRoot}`,
      x: rect.left,
      y: rect.bottom,
      onPick: (launcherId) => splitPane(pane, direction, launcherId),
    });
  }

  // click = quick split; shift-click / right-click / touch long-press = pick a launcher.
  function wireSplitButton(btn, pane, direction) {
    let pressTimer = null;
    let longPressed = false;
    btn.addEventListener("click", (e) => {
      if (longPressed) {
        longPressed = false; // the release after a long-press is not a click
        return;
      }
      if (e.shiftKey) chooseLauncherFor(pane, direction, btn);
      else splitPane(pane, direction);
    });
    btn.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      chooseLauncherFor(pane, direction, btn);
    });
    btn.addEventListener("pointerdown", (e) => {
      longPressed = false;
      if (e.pointerType !== "touch") return;
      pressTimer = setTimeout(() => {
        longPressed = true;
        chooseLauncherFor(pane, direction, btn);
      }, 500);
    });
    for (const ev of ["pointerup", "pointercancel", "pointermove"])
      btn.addEventListener(ev, () => clearTimeout(pressTimer));
  }

  const tabGroups = new Map();
  let collapsedGroups = new Set();
  try {
    const saved = JSON.parse(store.get("cockpit.tabgroups.collapsed") ?? "[]");
    if (Array.isArray(saved)) collapsedGroups = new Set(saved.filter((p) => typeof p === "string"));
  } catch {
    // Invalid saved disclosure state leaves groups expanded.
  }
  let nextGroupId = 0;
  const workspaceOf = (tab) => leavesOf(tab.root)[0]?.dir || "Unknown location";
  const visibleTabs = () =>
    [...tabGroups.keys()].flatMap((path) =>
      collapsedGroups.has(path) ? [] : tabList.filter((t) => workspaceOf(t) === path),
    );
  function workspaceLabel(path) {
    const relative = relDir(path);
    const label = relative === null ? shortCwd(path) : relative || launchRoot;
    const chars = Array.from(label);
    return chars.length > 32 ? `${chars.slice(0, 9).join("")}…${chars.slice(-22).join("")}` : label;
  }

  function refreshTabGroups() {
    const grouped = new Map();
    for (const tab of tabList) {
      const path = workspaceOf(tab);
      if (!grouped.has(path)) grouped.set(path, []);
      grouped.get(path).push(tab);
    }
    for (const [path, group] of tabGroups) {
      if (grouped.has(path)) continue;
      // Preserve tab nodes if removing their former group (e.g. after closing a split).
      for (const tab of tabList) if (group.members.contains(tab.el)) tabsEl.append(tab.el);
      if (group.el.contains(document.activeElement)) (activeTab?.main ?? addTabBtn).focus();
      group.el.remove();
      tabGroups.delete(path);
    }
    for (const [path, tabs] of grouped) {
      let group = tabGroups.get(path);
      if (!group) {
        const box = el("div", "tabgroup");
        box.setAttribute("role", "group");
        box.setAttribute("aria-label", path);
        const button = el("button", "tabgroup-toggle");
        button.type = "button";
        const caret = el("span", "group-caret");
        caret.setAttribute("aria-hidden", "true");
        const label = el("span", "group-label");
        const count = el("span", "group-count");
        const current = el("span", "group-current", "active");
        const members = el("div", "tabgroup-members");
        members.setAttribute("role", "tablist");
        members.setAttribute("aria-label", path);
        members.id = `workspace-tabs-${++nextGroupId}`;
        button.setAttribute("aria-controls", members.id);
        button.append(caret, label, count, current);
        box.append(button, members);
        group = { el: box, button, caret, label, count, current, members };
        tabGroups.set(path, group);
        tabsEl.append(box);
        button.addEventListener("click", () => {
          if (collapsedGroups.has(path)) collapsedGroups.delete(path);
          else collapsedGroups.add(path);
          refreshTabGroups();
          store.set("cockpit.tabgroups.collapsed", JSON.stringify([...collapsedGroups]));
        });
      }
      const collapsed = collapsedGroups.has(path);
      const active = tabs.includes(activeTab);
      group.button.setAttribute("aria-expanded", String(!collapsed));
      group.button.setAttribute(
        "aria-label",
        `${path}, ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}${active ? ", active terminal" : ""}`,
      );
      group.button.title = path;
      group.label.textContent = workspaceLabel(path);
      group.count.textContent = String(tabs.length);
      group.caret.textContent = collapsed ? "▸" : "▾";
      group.current.hidden = !collapsed || !active;
      group.el.classList.toggle("contains-active", active);
      group.el.classList.toggle("collapsed", collapsed);
      for (const tab of tabs) {
        if (tab.el.parentElement !== group.members) group.members.append(tab.el);
        tab.el.hidden = collapsed;
      }
    }
  }

  // -- + button: pick a launcher for the focused pane's directory, open in a new tab --
  const addTabBtn = document.getElementById("addtab");
  addTabBtn.addEventListener("click", () => {
    const path = relDir(activeTab?.focus?.dir ?? "") ?? "";
    const rect = addTabBtn.getBoundingClientRect();
    showLauncherMenu({
      title: `new tab · ${path || launchRoot}`,
      x: rect.left,
      y: rect.bottom,
      onPick: (launcherId) => launch(path, launcherId),
    });
  });

  document.getElementById("treeconfig").addEventListener("click", openConfigEditor);
  // Native menu actions enter through a fixed event, without exposing Node or IPC to the page.
  window.addEventListener("cockpit:desktop-action", (event) => {
    if (event instanceof CustomEvent && event.detail === "copy") {
      const selected = [...panes.values()].find((p) => p.el.contains(document.activeElement));
      const text = selected?.term.getSelection();
      if (text) void navigator.clipboard.writeText(text).catch((err) => reportError(`Copy failed: ${err.message}`));
      else document.execCommand("copy");
      return;
    }
    if (!(event instanceof CustomEvent) || document.querySelector("dialog[open]")) return;
    const inServers =
      serverDrawer.open &&
      serverPanes().some(
        (p) => p.el.contains(document.activeElement) || p.serverTab.el.contains(document.activeElement),
      );
    const pane = inServers ? serverFocus : activeTab?.focus;
    switch (event.detail) {
      case "new-tab":
        addTabBtn.click();
        break;
      case "close-tab":
        if (inServers && pane) removePane(pane);
        else if (activeTab) closeTab(activeTab);
        break;
      case "close-pane":
        if (pane) removePane(pane);
        break;
      case "edit-launchers":
        openConfigEditor();
        break;
      case "edit-servers":
        Reflect.get(window, "CockpitServerConfigEditor")?.open();
        break;
      case "toggle-workspace":
        applyCollapsed(!document.body.classList.contains("tree-collapsed"));
        break;
      case "toggle-servers":
        if (serverDrawer.open && inServers) serverDrawer.querySelector("summary").focus();
        serverDrawer.open = !serverDrawer.open;
        break;
      case "start-server":
        serverDrawer.open = true;
        serverStart.focus();
        serverStart.showPicker();
        break;
      case "split-right":
      case "split-down":
        if (pane && !inServers) void splitPane(pane, event.detail === "split-right" ? "row" : "col");
        break;
      case "next-tab":
      case "previous-tab": {
        const delta = event.detail === "next-tab" ? 1 : -1;
        if (inServers) {
          const items = serverPanes();
          selectServer(items[(items.indexOf(serverFocus) + delta + items.length) % items.length], true);
        } else if (visibleTabs().length) {
          const items = visibleTabs();
          activateTab(items[(items.indexOf(activeTab) + delta + items.length) % items.length]);
        }
        break;
      }
    }
  });
  // A saved config may have changed `root`: the cached tree, the root row's name and any open
  // launcher menu all describe the old root. refreshLaunchers() recomputes launchRoot.
  addEventListener("cockpit:config-saved", async () => {
    await refreshLaunchers();
    closeMenu();
    nodes.clear();
    nodes.set("", { open: true, entries: [], loaded: false });
    renderTree();
    loadNode("");
  });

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
