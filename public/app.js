// cw cockpit spike: poll `claude agents --json`, attach background sessions in xterm.js.
(() => {
  const token = new URLSearchParams(location.search).get("t") ?? "";
  const q = `t=${encodeURIComponent(token)}`;
  const listEl = document.getElementById("list");
  const tabsEl = document.getElementById("tabs");
  const panesEl = document.getElementById("panes");
  const emptyEl = document.getElementById("empty");
  const errEl = document.getElementById("err");
  const countEl = document.getElementById("count");
  const tabs = new Map(); // id -> {tab, dot, label, pane, term, fit, ws, banner}
  let active = null;
  let agents = [];
  let lastSignature = "";

  // xterm stylesheet is token-gated like everything else, so link it with the token.
  document.getElementById("xtermcss").href = `/vendor/xterm.css?${q}`;

  const isAttachable = (a) => a.kind === "background" && typeof a.id === "string";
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

  function buildModel() {
    const visible = agents.filter((a) => stateOf(a) !== "done" || a.kind === "interactive");
    const groups = new Map();
    for (const a of visible) {
      const key = shortCwd(a.cwd);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(a);
    }
    return [...groups]
      .sort(([x], [y]) => x.localeCompare(y))
      .map(([cwd, items]) => ({ cwd, items: items.sort((x, y) => rank(x) - rank(y)) }));
  }

  function renderList() {
    const model = buildModel();
    // Skip the DOM rebuild when nothing visible changed: rebuilding every poll
    // dropped taps that landed mid-render and reset the scroll position.
    const signature = JSON.stringify([model.map((g) => [g.cwd, g.items.map((a) => [keyOf(a), a.name, a.kind, stateOf(a)])]), active]);
    if (signature === lastSignature) return;
    lastSignature = signature;

    countEl.textContent = String(model.reduce((n, g) => n + g.items.length, 0));
    const scroll = listEl.scrollTop;
    listEl.replaceChildren();
    for (const { cwd, items } of model) {
      const g = document.createElement("div");
      g.className = "group";
      g.textContent = cwd;
      listEl.append(g);
      for (const a of items) {
        const can = isAttachable(a);
        const row = document.createElement("button");
        row.type = "button";
        row.dataset.key = keyOf(a);
        row.className = `row s-${dotClass(a) || "idle"}${can ? "" : " locked"}${a.id && a.id === active ? " active" : ""}`;
        if (!can) row.setAttribute("aria-disabled", "true");
        row.title = can ? "attach" : "Owned by a terminal session; not attachable from here.";
        const dot = document.createElement("span");
        dot.className = `dot ${dotClass(a)}`;
        const text = document.createElement("span");
        text.className = "rowtext";
        const name = document.createElement("span");
        name.className = "name";
        name.textContent = a.name ?? a.id ?? "(unnamed)";
        text.append(name);
        if (!can) {
          const hint = document.createElement("span");
          hint.className = "hint";
          hint.textContent = "terminal-owned · view only";
          text.append(hint);
        }
        const tag = document.createElement("span");
        tag.className = "tag";
        tag.textContent = `${can ? "bg" : "tty"} ${stateOf(a)}`;
        row.append(dot, text, tag);
        listEl.append(row);
      }
    }
    listEl.scrollTop = scroll;
  }

  // One delegated handler: rows are rebuilt, the listener is not.
  listEl.addEventListener("click", (e) => {
    const row = e.target.closest(".row");
    if (!row || row.classList.contains("locked")) return;
    const a = agents.find((x) => keyOf(x) === row.dataset.key);
    if (a && isAttachable(a)) openSession(a);
  });

  function updateTabs() {
    for (const [id, t] of tabs) {
      const a = agents.find((x) => x.id === id);
      t.dot.className = `dot ${a ? dotClass(a) : ""}`;
    }
  }

  async function poll() {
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

  function openSession(a) {
    const id = a.id;
    if (tabs.has(id)) return setActive(id);

    // Tab = one bordered box holding two real buttons: select and close.
    const tab = document.createElement("div");
    tab.className = "tab";
    tab.setAttribute("role", "presentation");
    const main = document.createElement("button");
    main.type = "button";
    main.className = "tabmain";
    main.setAttribute("role", "tab");
    const dot = document.createElement("span");
    dot.className = `dot ${dotClass(a)}`;
    const label = document.createElement("span");
    label.textContent = a.name ?? id;
    main.append(dot, label);
    const x = document.createElement("button");
    x.type = "button";
    x.className = "x";
    x.setAttribute("aria-label", `close ${a.name ?? id}`);
    x.textContent = "×";
    tab.append(main, x);

    const pane = document.createElement("div");
    pane.className = "pane";
    const banner = document.createElement("button");
    banner.type = "button";
    banner.className = "banner";
    const host = document.createElement("div");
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

  poll();
  setInterval(poll, 3000);
})();
