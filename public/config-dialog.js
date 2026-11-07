// Launcher config editor dialog. Self-contained: injects its own markup and styles and
// exposes window.CockpitConfigEditor.open() for app.js to call. On a successful save it
// dispatches a "cockpit:config-saved" event on window so the sidebar can reload.
(() => {
  for (const serverMode of [false, true]) {
    const prefix = serverMode ? "server-cfg" : "cfg";
    const endpoint = serverMode ? "/api/server-config" : "/api/config";
    const savedEvent = serverMode ? "cockpit:server-config-saved" : "cockpit:config-saved";
    const collection = serverMode ? "servers" : "launchers";
    const token = new URLSearchParams(location.search).get("t") ?? "";
    const q = `t=${encodeURIComponent(token)}`;
    const VALIDATE_DELAY_MS = 400;

    const EXAMPLES = {
      worktree: {
        id: "claude-worktree",
        label: "Claude (worktree)",
        command: ["claude", "--worktree"],
      },
      bedrock: {
        id: "claude-bedrock",
        label: "Claude (Bedrock)",
        command: ["claude"],
        env: {
          CLAUDE_CODE_USE_BEDROCK: "1",
          AWS_REGION: "us-east-1",
          AWS_PROFILE: "your-profile",
        },
      },
    };
    const examples = serverMode
      ? {
          server: { id: "dev-server", label: "Development server", command: ["pnpm", "dev"], path: "" },
        }
      : EXAMPLES;

    const css = `
    #cfg-dialog { padding: 0; border: 2px solid var(--line); background: var(--bg); color: var(--fg);
                  width: min(860px, calc(100vw - 32px)); max-width: none; height: min(720px, calc(100vh - 32px));
                  max-height: none; font: 14px/1.4 system-ui, sans-serif; }
    #cfg-dialog[open] { display: flex; flex-direction: column; }
    #cfg-dialog::backdrop { background: rgba(0, 0, 0, .55); }
    #cfg-dialog * { box-sizing: border-box; }
    #cfg-dialog .cfg-head { padding: 12px; background: var(--panel); border-bottom: 2px solid var(--line); flex: none; }
    #cfg-dialog h2 { margin: 0; font: 600 11px/1 ui-monospace, 'DejaVu Sans Mono', monospace;
                     letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
    #cfg-dialog .cfg-path { margin-top: 8px; font: 12px/1.3 ui-monospace, 'DejaVu Sans Mono', monospace;
                            color: var(--muted); word-break: break-all; }
    #cfg-dialog .cfg-new { margin-top: 4px; font-size: 12px; color: var(--warn); }
    #cfg-dialog .cfg-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
    #cfg-dialog .cfg-body[hidden] { display: none; }
    #cfg-dialog .cfg-tools { padding: 8px 12px; border-bottom: 1px solid var(--line); display: flex;
                             flex-wrap: wrap; gap: 4px 12px; align-items: center; flex: none; }
    #cfg-dialog .cfg-tools label { font: 600 11px/1 ui-monospace, 'DejaVu Sans Mono', monospace;
                                   letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
    #cfg-dialog select { min-height: 40px; padding: 0 8px; border: 1px solid var(--line); border-radius: 0;
                         background: var(--panel); color: var(--fg); font: inherit; max-width: 100%; }
    #cfg-dialog .cfg-hint { flex-basis: 100%; font-size: 12px; color: var(--muted); }
    #cfg-dialog .cfg-hint:empty { display: none; }
    #cfg-dialog .cfg-hint.warn { color: var(--warn); }
    #cfg-dialog textarea { flex: 1; min-height: 120px; width: 100%; margin: 0; padding: 10px 12px; resize: none;
                           border: 0; border-radius: 0; background: var(--term-bg); color: var(--term-fg);
                           font: 13px/1.5 ui-monospace, 'DejaVu Sans Mono', monospace; white-space: pre;
                           overflow: auto; tab-size: 2; }
    #cfg-dialog textarea:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
    #cfg-dialog .cfg-status { flex: none; max-height: 30%; overflow: auto; padding: 8px 12px;
                              border-top: 1px solid var(--line); background: var(--panel);
                              font: 12px/1.4 ui-monospace, 'DejaVu Sans Mono', monospace; min-height: 36px; }
    #cfg-dialog .cfg-status.ok { color: var(--done); }
    #cfg-dialog .cfg-status.bad { color: var(--bad); }
    #cfg-dialog .cfg-status.pending { color: var(--muted); }
    #cfg-dialog .cfg-status ul { margin: 0; padding: 0; list-style: none; }
    #cfg-dialog .cfg-status li { padding: 2px 0 2px 10px; border-left: 3px solid var(--bad); margin: 2px 0;
                                 white-space: pre-wrap; word-break: break-word; }
    #cfg-dialog .cfg-msg { padding: 16px 12px; color: var(--warn); }
    #cfg-dialog .cfg-foot { flex: none; display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 12px;
                            border-top: 2px solid var(--line); background: var(--panel); }
    #cfg-dialog .cfg-foot .cfg-spacer { flex: 1; }
    #cfg-dialog button { min-height: 40px; min-width: 40px; padding: 0 16px; border: 1px solid var(--line);
                         border-radius: 0; background: var(--bg); color: var(--fg); font: inherit; cursor: pointer; }
    #cfg-dialog button:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 12%, var(--bg)); }
    #cfg-dialog button.primary { border: 2px solid var(--accent); font-weight: 600; }
    #cfg-dialog button:disabled { opacity: .45; cursor: not-allowed; }
    @media (max-width: 700px) {
      #cfg-dialog { width: 100vw; height: 100vh; height: 100dvh; border: 0; }
      #cfg-dialog .cfg-foot button { flex: 1 1 auto; }
      #cfg-dialog .cfg-foot .cfg-spacer { display: none; }
    }
  `;

    /**
     * @param {string} tag
     * @param {{className?: string, text?: string, id?: string}} [opts]
     * @returns {HTMLElement}
     */
    function make(tag, opts = {}) {
      const node = document.createElement(tag);
      if (opts.className) node.className = opts.className;
      if (opts.text !== undefined) node.textContent = opts.text;
      if (opts.id) node.id = opts.id;
      return node;
    }

    /**
     * @param {string} text
     * @param {string} className
     * @returns {HTMLButtonElement}
     */
    function makeButton(text, className = "") {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = text;
      if (className) b.className = className;
      return b;
    }

    /** @type {null | {dialog: HTMLDialogElement, path: HTMLElement, isNew: HTMLElement, body: HTMLElement,
     *    area: HTMLTextAreaElement, status: HTMLElement, hint: HTMLElement, select: HTMLSelectElement,
     *    save: HTMLButtonElement, reset: HTMLButtonElement, close: HTMLButtonElement, msg: HTMLElement}} */
    let ui = null;

    // Per-open state.
    let opener = null;
    let loadedText = "";
    let defaultText = "";
    let seq = 0; // validation request counter; stale responses are ignored
    let validatedText = null; // text the last accepted validation response was for
    let validOk = false;
    let inFlight = 0; // validate/save requests that gate the Save button
    let saving = false;
    let timer = 0;
    // Bumped on every open and every close. Async work captures it at start and drops its
    // results (and its inFlight/saving bookkeeping, which open() already reset) when it changed.
    let gen = 0;
    // True while the file does not exist yet, or after "Reset to defaults": Save is allowed even
    // though the text equals what was loaded, so a first-time user can write the template.
    let forceDirty = false;

    function build() {
      const style = document.createElement("style");
      style.textContent = css.replaceAll("#cfg-", `#${prefix}-`);
      document.head.appendChild(style);

      const dialog = document.createElement("dialog");
      dialog.id = `${prefix}-dialog`;
      dialog.setAttribute("aria-labelledby", `${prefix}-title`);

      const head = make("div", { className: "cfg-head" });
      const title = make("h2", { text: serverMode ? "Server commands" : "Launchers", id: `${prefix}-title` });
      const path = make("div", { className: "cfg-path" });
      const isNew = make("div", { className: "cfg-new", text: "will be created on first save" });
      isNew.hidden = true;
      head.append(title, path, isNew);

      const msg = make("div", { className: "cfg-msg" });
      msg.setAttribute("role", "alert");
      msg.hidden = true;

      const body = make("div", { className: "cfg-body" });
      const tools = make("div", { className: "cfg-tools" });
      const selLabel = make("label", { text: "Insert example" });
      selLabel.setAttribute("for", `${prefix}-example`);
      const select = document.createElement("select");
      select.id = `${prefix}-example`;
      for (const [value, text] of serverMode
        ? [
            ["", "Insert example…"],
            ["server", "Development server"],
          ]
        : [
            ["", "Insert example…"],
            ["worktree", "Claude in a git worktree"],
            ["bedrock", "Claude via Amazon Bedrock"],
          ]) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        select.appendChild(o);
      }
      const hint = make("div", { className: "cfg-hint" });
      hint.setAttribute("aria-live", "polite");
      tools.append(selLabel, select, hint);

      const area = document.createElement("textarea");
      area.id = `${prefix}-text`;
      area.setAttribute(
        "aria-label",
        serverMode ? "Server command configuration (JSON)" : "Launcher configuration (JSON)",
      );
      area.spellcheck = false;
      area.wrap = "off";
      area.setAttribute("autocapitalize", "off");
      area.setAttribute("autocomplete", "off");
      area.setAttribute("autocorrect", "off");

      const status = make("div", { className: "cfg-status pending" });
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      body.append(tools, area, status);

      const foot = make("div", { className: "cfg-foot" });
      const save = makeButton("Save", "primary");
      save.disabled = true;
      const reset = makeButton("Reset to defaults");
      const spacer = make("span", { className: "cfg-spacer" });
      const close = makeButton("Close");
      foot.append(save, reset, spacer, close);

      dialog.append(head, msg, body, foot);
      document.body.appendChild(dialog);

      ui = { dialog, path, isNew, body, area, status, hint, select, save, reset, close, msg };

      area.addEventListener("input", onInput);
      select.addEventListener("change", onExample);
      save.addEventListener("click", () => void doSave());
      reset.addEventListener("click", onReset);
      close.addEventListener("click", requestClose);
      dialog.addEventListener("cancel", (e) => {
        e.preventDefault();
        requestClose();
      });
      dialog.addEventListener("close", onClosed);
      dialog.addEventListener("keydown", (e) => {
        if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
          e.preventDefault();
          if (canSave()) void doSave();
        }
      });
    }

    function isDirty() {
      return !!ui && ui.area.value !== loadedText;
    }

    function canSave() {
      if (!ui || ui.msg.hidden === false) return false;
      return validOk && validatedText === ui.area.value && (isDirty() || forceDirty) && inFlight === 0 && !saving;
    }

    function refreshButtons() {
      if (!ui) return;
      ui.save.disabled = !canSave();
    }

    /**
     * @param {"ok" | "bad" | "pending"} kind
     * @param {string | string[]} content
     */
    function setStatus(kind, content) {
      if (!ui) return;
      ui.status.className = `cfg-status ${kind}`;
      ui.status.replaceChildren();
      if (Array.isArray(content)) {
        const ul = document.createElement("ul");
        for (const p of content) {
          const li = document.createElement("li");
          li.textContent = p;
          ul.appendChild(li);
        }
        ui.status.appendChild(ul);
      } else {
        ui.status.textContent = content;
      }
    }

    /**
     * @param {{ok?: boolean, problems?: string[], summary?: {root?: string, default?: string, launchers?: unknown[], servers?: unknown[]} | null}} r
     */
    function showResult(r) {
      const problems = Array.isArray(r.problems) ? r.problems : [];
      if (r.ok && problems.length === 0) {
        const s = r.summary ?? {};
        const items = s[collection];
        const n = Array.isArray(items) ? items.length : 0;
        setStatus(
          "ok",
          serverMode
            ? `valid: root ${s.root ?? "?"}, ${n} server command${n === 1 ? "" : "s"}`
            : `valid: root ${s.root ?? "?"}, ${n} launcher${n === 1 ? "" : "s"}, default ${s.default ?? "?"}`,
        );
      } else {
        setStatus("bad", problems.length ? problems : ["invalid configuration"]);
      }
    }

    /**
     * @param {string} url
     * @param {unknown} payload
     */
    function postJson(url, payload) {
      return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    async function validateNow() {
      if (!ui) return;
      const text = ui.area.value;
      const mine = ++seq;
      const g = gen;
      inFlight++;
      refreshButtons();
      try {
        const res = await postJson(`${endpoint}/validate?${q}`, { text });
        const data = await res.json();
        if (g !== gen || mine !== seq || !ui) return; // closed/reopened, or a newer edit superseded this
        if (!res.ok && !Array.isArray(data.problems)) {
          validOk = false;
          validatedText = null;
          setStatus("bad", [data.error ?? `validation failed (HTTP ${res.status})`]);
        } else {
          validOk = !!data.ok;
          validatedText = text;
          showResult(data);
        }
      } catch (err) {
        if (g !== gen || mine !== seq) return;
        validOk = false;
        validatedText = null;
        setStatus("bad", [`could not reach the cockpit server to validate: ${errText(err)}`]);
      } finally {
        if (g === gen) {
          inFlight--; // a previous generation's count was already reset by open()
          refreshButtons();
        }
      }
    }

    /** @param {unknown} err */
    function errText(err) {
      return err instanceof Error ? err.message : String(err);
    }

    function onInput() {
      if (!ui) return;
      seq++; // invalidate any in-flight validation for older text
      validOk = false;
      validatedText = null;
      setStatus("pending", "validating…");
      refreshButtons();
      clearTimeout(timer);
      timer = window.setTimeout(() => void validateNow(), VALIDATE_DELAY_MS);
    }

    /** @param {string} text */
    function setHint(text, warn = false) {
      if (!ui) return;
      ui.hint.textContent = text;
      ui.hint.classList.toggle("warn", warn);
    }

    function onExample() {
      if (!ui) return;
      const key = ui.select.value;
      ui.select.value = "";
      if (!key || !(key in examples)) return;
      const example = structuredClone(examples[key]);
      let doc;
      try {
        doc = JSON.parse(ui.area.value);
      } catch {
        setHint("Fix the JSON syntax first; the editor cannot add an example to text it cannot parse.", true);
        return;
      }
      if (doc === null || typeof doc !== "object" || Array.isArray(doc)) {
        setHint("The config must be a JSON object before an example can be added.", true);
        return;
      }
      if (doc[collection] === undefined) doc[collection] = [];
      if (!Array.isArray(doc[collection])) {
        setHint(`"${collection}" is not a list; fix it first.`, true);
        return;
      }
      const taken = new Set(doc[collection].map((l) => l?.id));
      const base = example.id;
      let n = 2;
      while (taken.has(example.id)) example.id = `${base}-${n++}`;
      doc[collection].push(example);
      ui.area.value = `${JSON.stringify(doc, null, 2)}\n`;
      setHint(key === "bedrock" ? "Replace the placeholder region and profile with your own." : "");
      onInput();
      ui.area.focus();
    }

    function onReset() {
      if (!ui) return;
      ui.area.value = defaultText;
      setHint("");
      // Saving must stay possible even when the defaults equal the loaded text.
      forceDirty = true;
      onInput();
      ui.area.focus();
    }

    function requestClose() {
      if (!ui) return;
      if (isDirty() && !window.confirm(`Discard unsaved changes to the ${serverMode ? "server" : "launcher"} config?`))
        return;
      ui.dialog.close();
    }

    function onClosed() {
      // The close event is queued, so it can arrive after a quick reopen; that open owns the state.
      if (ui?.dialog.open) return;
      clearTimeout(timer);
      seq++;
      gen++;
      const back = opener;
      opener = null;
      if (back && typeof back.focus === "function" && document.contains(back)) back.focus();
    }

    async function doSave() {
      if (!ui || !canSave()) return;
      const text = ui.area.value;
      const g = gen;
      saving = true;
      seq++; // drop any pending validation; the save response is authoritative
      clearTimeout(timer);
      refreshButtons();
      setStatus("pending", "saving…");
      try {
        const res = await postJson(`${endpoint}?${q}`, { text });
        const data = await res.json().catch(() => ({}));
        if (res.ok && data.saved) {
          if (g !== gen) {
            // The dialog was closed (and maybe reopened) meanwhile; the file did change on disk.
            window.dispatchEvent(new CustomEvent(savedEvent));
            return;
          }
          loadedText = text; // so closing does not ask about discarding
          forceDirty = false;
          saving = false;
          ui.dialog.close();
          window.dispatchEvent(new CustomEvent(savedEvent));
          return;
        }
        if (g !== gen) return;
        validOk = false;
        validatedText = null;
        if (Array.isArray(data.problems) && data.problems.length) {
          showResult(data);
        } else {
          setStatus("bad", [data.error ?? `save failed (HTTP ${res.status})`]);
        }
      } catch (err) {
        if (g !== gen) return;
        setStatus("bad", [`could not reach the cockpit server to save: ${errText(err)}`]);
      } finally {
        if (g === gen) {
          saving = false;
          refreshButtons();
        }
      }
    }

    /** @param {string} message */
    function showBlocked(message) {
      if (!ui) return;
      ui.msg.textContent = message;
      ui.msg.hidden = false;
      ui.body.hidden = true;
      ui.save.hidden = true;
      ui.reset.hidden = true;
    }

    async function open() {
      if (!ui) build();
      if (!ui || ui.dialog.open) return;
      clearTimeout(timer); // a validate timer left by a previous session must not fire into this one
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      loadedText = "";
      defaultText = "";
      validOk = false;
      validatedText = null;
      inFlight = 0;
      saving = false;
      forceDirty = false;
      seq++;
      const g = ++gen;
      ui.msg.hidden = true;
      ui.body.hidden = false;
      ui.save.hidden = false;
      ui.reset.hidden = false;
      ui.isNew.hidden = true;
      ui.path.textContent = "loading…";
      ui.area.value = "";
      ui.area.disabled = true;
      ui.select.value = "";
      setHint("");
      setStatus("pending", "loading…");
      refreshButtons();
      ui.dialog.showModal();
      try {
        const res = await fetch(`${endpoint}?${q}`);
        const data = await res.json().catch(() => ({}));
        if (!ui || g !== gen) return; // closed or reopened while loading
        if (!res.ok) {
          ui.path.textContent = "";
          showBlocked(data.error ?? `could not load the config (HTTP ${res.status})`);
          ui.close.focus();
          return;
        }
        loadedText = data.text ?? "";
        defaultText = data.defaultText ?? "";
        ui.path.textContent = data.path ?? "";
        ui.isNew.hidden = !!data.exists;
        forceDirty = !data.exists; // a file that is not on disk yet can be saved as-is
        ui.area.disabled = false;
        ui.area.value = loadedText;
        ui.area.focus();
        ui.area.setSelectionRange(0, 0);
        ui.area.scrollTop = 0;
        await validateNow();
      } catch (err) {
        if (!ui || g !== gen) return;
        ui.path.textContent = "";
        showBlocked(`Could not reach the cockpit server: ${errText(err)}`);
        ui.close.focus();
      }
    }

    Object.assign(window, { [serverMode ? "CockpitServerConfigEditor" : "CockpitConfigEditor"]: { open } });
  }
})();
