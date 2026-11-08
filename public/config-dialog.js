// Schema-driven launcher and server command editors. The browser builds a form
// from the schema returned with each config; JSON remains an internal save format.
(() => {
  for (const serverMode of [false, true]) {
    const prefix = serverMode ? "server-cfg" : "cfg";
    const endpoint = serverMode ? "/api/server-config" : "/api/config";
    const savedEvent = serverMode ? "cockpit:server-config-saved" : "cockpit:config-saved";
    const collection = serverMode ? "servers" : "launchers";
    const title = serverMode ? "Server commands" : "Launchers";
    const token = new URLSearchParams(location.search).get("t") ?? "";
    const query = `t=${encodeURIComponent(token)}`;
    const validateDelay = 400;
    const examples = serverMode
      ? [
          {
            value: "server",
            label: "Development server",
            config: { id: "dev-server", label: "Development server", command: ["pnpm", "dev"], path: "" },
          },
        ]
      : [
          {
            value: "worktree",
            label: "Claude in a git worktree",
            config: { id: "claude-worktree", label: "Claude (worktree)", command: ["claude", "--worktree"] },
          },
          {
            value: "bedrock",
            label: "Claude via Amazon Bedrock",
            config: {
              id: "claude-bedrock",
              label: "Claude (Bedrock)",
              command: ["claude"],
              env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "us-east-1", AWS_PROFILE: "your-profile" },
            },
          },
        ];

    const css = `
      #cfg-dialog { padding: 0; border: 2px solid var(--line); background: var(--bg); color: var(--fg);
                    width: min(860px, calc(100vw - 32px)); max-width: none; height: min(760px, calc(100vh - 32px));
                    max-height: none; font: var(--font-label)/1.45 system-ui, sans-serif; }
      #cfg-dialog[open] { display: flex; flex-direction: column; }
      #cfg-dialog::backdrop { background: var(--backdrop); }
      #cfg-dialog * { box-sizing: border-box; }
      #cfg-dialog .cfg-head { padding: 12px 16px; background: var(--panel); border-bottom: 2px solid var(--line); flex: none; }
      #cfg-dialog h2 { margin: 0; font: 600 var(--font-micro)/1 ui-monospace, 'DejaVu Sans Mono', monospace;
                       letter-spacing: .12em; text-transform: uppercase; color: var(--muted); }
      #cfg-dialog .cfg-path { margin-top: 8px; font: var(--font-meta)/1.35 ui-monospace, 'DejaVu Sans Mono', monospace;
                              color: var(--muted); overflow-wrap: anywhere; }
      #cfg-dialog .cfg-new { margin-top: 4px; font-size: var(--font-meta); color: var(--warn); }
      #cfg-dialog .cfg-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
      #cfg-dialog .cfg-body[hidden] { display: none; }
      #cfg-dialog .cfg-form { overflow: auto; min-height: 0; padding: 16px; }
      #cfg-dialog .cfg-field { display: flex; flex-direction: column; gap: 5px; margin: 0 0 16px; min-width: 0; }
      #cfg-dialog .cfg-field > label, #cfg-dialog .cfg-group > legend, #cfg-dialog .cfg-choice > legend {
        font-weight: 600; color: var(--fg);
      }
      #cfg-dialog .cfg-required { color: var(--fg); font-size: var(--font-micro); font-weight: 500; }
      #cfg-dialog .cfg-help { color: var(--muted); font-size: var(--font-meta); }
      #cfg-dialog input, #cfg-dialog select { min-height: 40px; width: 100%; min-width: 0; padding: 7px 9px;
        border: 1px solid var(--line); border-radius: 0; background: var(--panel); color: var(--fg); font: inherit; }
      #cfg-dialog input:focus-visible, #cfg-dialog select:focus-visible, #cfg-dialog button:focus-visible {
        outline: 2px solid var(--accent); outline-offset: 2px; }
      #cfg-dialog .cfg-root { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 16px; }
      #cfg-dialog .cfg-root > .cfg-field:first-child { grid-column: 1 / -1; }
      #cfg-dialog .cfg-root > .cfg-group { grid-column: 1 / -1; }
      #cfg-dialog .cfg-group { min-width: 0; margin: 8px 0 20px; padding: 12px; border: 1px solid var(--line); }
      #cfg-dialog .cfg-group > legend { padding: 0 6px; font-size: var(--font-group); }
      #cfg-dialog .cfg-collection { display: flex; flex-direction: column; gap: 12px; }
      #cfg-dialog .cfg-card { min-width: 0; padding: 12px; border: 1px solid var(--line-soft); background: var(--panel); }
      #cfg-dialog .cfg-card-head { display: flex; align-items: center; justify-content: space-between; gap: 10px;
        margin: 0 0 12px; padding-bottom: 8px; border-bottom: 1px solid var(--line-soft); }
      #cfg-dialog .cfg-card-title { overflow-wrap: anywhere; font-weight: 600; }
      #cfg-dialog .cfg-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0 14px; }
      #cfg-dialog .cfg-grid > .cfg-field { min-width: 0; }
      #cfg-dialog .cfg-array, #cfg-dialog .cfg-map { display: flex; flex-direction: column; gap: 8px; }
      #cfg-dialog .cfg-array-row, #cfg-dialog .cfg-map-row { display: flex; align-items: center; gap: 8px; min-width: 0; }
      #cfg-dialog .cfg-array-row input, #cfg-dialog .cfg-map-row input { flex: 1; }
      #cfg-dialog .cfg-map-row { align-items: flex-start; }
      #cfg-dialog .cfg-map-row .cfg-map-name { flex: .9; }
      #cfg-dialog .cfg-map-row .cfg-map-value { flex: 1.1; }
      #cfg-dialog .cfg-choice { min-width: 0; margin: 0 0 12px; padding: 0; border: 0; }
      #cfg-dialog .cfg-choice > legend { margin-bottom: 6px; }
      #cfg-dialog .cfg-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 4px; }
      #cfg-dialog button { min-height: 40px; min-width: 40px; padding: 0 12px; border: 1px solid var(--line);
        border-radius: 0; background: var(--bg); color: var(--fg); font: inherit; cursor: pointer; }
      #cfg-dialog button:hover:not(:disabled) { background: color-mix(in srgb, var(--accent) 12%, var(--bg)); }
      #cfg-dialog button.primary { border: 2px solid var(--accent); font-weight: 600; }
      #cfg-dialog button.remove { flex: none; color: var(--bad); }
      #cfg-dialog button:disabled { opacity: .5; cursor: not-allowed; }
      #cfg-dialog .cfg-status { flex: none; max-height: 28%; overflow: auto; padding: 8px 12px;
        border-top: 1px solid var(--line); background: var(--panel); font: var(--font-meta)/1.4 ui-monospace, 'DejaVu Sans Mono', monospace;
        min-height: 36px; }
      #cfg-dialog .cfg-status.ok { color: var(--done); }
      #cfg-dialog .cfg-status.bad { color: var(--bad); }
      #cfg-dialog .cfg-status.pending { color: var(--muted); }
      #cfg-dialog .cfg-status ul { margin: 0; padding: 0; list-style: none; }
      #cfg-dialog .cfg-status li { padding: 2px 0 2px 10px; border-left: 3px solid var(--bad); margin: 2px 0;
        white-space: pre-wrap; overflow-wrap: anywhere; }
      #cfg-dialog .cfg-alert { margin: 12px 16px 0; padding: 10px 12px; border-left: 3px solid var(--warn);
        background: var(--panel); color: var(--fg); }
      #cfg-dialog .cfg-alert[hidden] { display: none; }
      #cfg-dialog .cfg-alert p { margin: 0 0 8px; }
      #cfg-dialog .cfg-blocked { padding: 16px; color: var(--bad); }
      #cfg-dialog .cfg-foot { flex: none; display: flex; flex-wrap: wrap; gap: 8px; padding: 10px 12px;
        border-top: 2px solid var(--line); background: var(--panel); }
      #cfg-dialog .cfg-foot .cfg-spacer { flex: 1; }
      @media (max-width: 700px) {
        #cfg-dialog { width: 100vw; height: 100vh; height: 100dvh; border: 0; }
        #cfg-dialog .cfg-form { padding: 12px; }
        #cfg-dialog .cfg-root, #cfg-dialog .cfg-grid { grid-template-columns: minmax(0, 1fr); }
        #cfg-dialog .cfg-root > .cfg-field:first-child { grid-column: auto; }
        #cfg-dialog .cfg-foot button { flex: 1 1 auto; }
        #cfg-dialog .cfg-foot .cfg-spacer { display: none; }
      }
    `;

    const make = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    const makeButton = (text, className = "") => {
      const button = make("button", className, text);
      button.type = "button";
      return button;
    };

    let ui = null;
    let opener = null;
    let schema = null;
    let model = null;
    let defaultText = "";
    let loadedSnapshot = "";
    let forceDirty = false;
    let recoveryNeedsReset = false;
    let seq = 0;
    let gen = 0;
    let validatedSnapshot = null;
    let validOk = false;
    let inFlight = 0;
    let saving = false;
    let timer = 0;

    function build() {
      const style = document.createElement("style");
      style.textContent = css.replaceAll("#cfg-", `#${prefix}-`);
      document.head.appendChild(style);

      const dialog = make("dialog", "");
      dialog.id = `${prefix}-dialog`;
      dialog.setAttribute("aria-labelledby", `${prefix}-title`);
      const head = make("div", "cfg-head");
      const heading = make("h2", "", title);
      heading.id = `${prefix}-title`;
      const path = make("div", "cfg-path");
      const isNew = make("div", "cfg-new", "This file will be created when you save.");
      isNew.hidden = true;
      head.append(heading, path, isNew);

      const recovery = make("div", "cfg-alert");
      recovery.setAttribute("role", "alert");
      recovery.hidden = true;
      const alert = make("div", "cfg-alert");
      alert.setAttribute("role", "alert");
      alert.hidden = true;
      const body = make("div", "cfg-body");
      const form = make("form", "cfg-form");
      form.setAttribute("aria-label", `${title} settings`);
      body.appendChild(form);
      const status = make("div", "cfg-status pending", "Loading…");
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");

      const foot = make("div", "cfg-foot");
      const save = makeButton("Save", "primary");
      save.disabled = true;
      const reset = makeButton("Reset to defaults");
      const spacer = make("span", "cfg-spacer");
      const close = makeButton("Close");
      foot.append(save, reset, spacer, close);
      dialog.append(head, recovery, alert, body, status, foot);
      document.body.appendChild(dialog);
      ui = { dialog, path, isNew, recovery, alert, body, form, status, save, reset, close };

      form.addEventListener("input", onFormInput);
      form.addEventListener("change", onFormChange);
      form.addEventListener("click", onFormClick);
      form.addEventListener("submit", (event) => event.preventDefault());
      save.addEventListener("click", () => void doSave());
      reset.addEventListener("click", onReset);
      close.addEventListener("click", requestClose);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        requestClose();
      });
      dialog.addEventListener("close", onClosed);
      dialog.addEventListener("keydown", (event) => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
          event.preventDefault();
          if (canSave()) void doSave();
        }
      });
    }

    const pathId = (path) => JSON.stringify(path);

    function getAtPath(path) {
      return path.reduce((value, part) => value?.[part], model);
    }

    function setAtPath(path, value) {
      if (!path.length) {
        model = value;
        return;
      }
      let parent = model;
      for (const part of path.slice(0, -1)) parent = parent[part];
      parent[path.at(-1)] = value;
    }

    function schemaDefault(node) {
      if (Object.hasOwn(node, "default")) return structuredClone(node.default);
      if (node.oneOf?.length) return schemaDefault(node.oneOf[0]);
      if (node.type === "object") return {};
      if (node.type === "array") return node["x-editor-collection"] ? [] : node.minItems ? [""] : [];
      if (node.type === "string") return "";
      if (node.type === "null") return null;
      if (node.type === "boolean") return false;
      return undefined;
    }

    function hydrate(node, value) {
      if (node.oneOf?.length) {
        const branch = node.oneOf.find((candidate) =>
          candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
        );
        return branch ? hydrate(branch, value) : schemaDefault(node);
      }
      if (node.type === "object") {
        const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
        const result = { ...source };
        for (const [key, child] of Object.entries(node.properties ?? {})) {
          if (Object.hasOwn(source, key)) result[key] = hydrate(child, source[key]);
          else if (Object.hasOwn(child, "default")) result[key] = structuredClone(child.default);
          else if ((node.required ?? []).includes(key)) result[key] = schemaDefault(child);
        }
        return result;
      }
      if (node.type === "array") {
        return Array.isArray(value) ? value.map((item) => hydrate(node.items ?? {}, item)) : schemaDefault(node);
      }
      if (node.type === "string") return typeof value === "string" ? value : schemaDefault(node);
      if (node.type === "null") return null;
      return value;
    }

    function documentForSave(node = schema, value = model) {
      if (!node) return value;
      if (node.oneOf?.length) {
        const branch = node.oneOf.find((candidate) =>
          candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
        );
        return branch ? documentForSave(branch, value) : value;
      }
      if (node.type === "object" && value && typeof value === "object" && !Array.isArray(value)) {
        const result = Object.create(null);
        for (const [key, item] of Object.entries(value)) {
          const child = node.properties?.[key] ?? node.additionalProperties;
          if (!child || (child["x-editor-omit-empty"] && item === "")) continue;
          result[key] = documentForSave(child, item);
        }
        return result;
      }
      if (node.type === "array" && Array.isArray(value))
        return value.map((item) => documentForSave(node.items ?? {}, item));
      return value;
    }

    function snapshot() {
      return JSON.stringify(documentForSave());
    }

    function isDirty() {
      return snapshot() !== loadedSnapshot;
    }

    function canSave() {
      return (
        !!ui &&
        !recoveryNeedsReset &&
        validOk &&
        validatedSnapshot === snapshot() &&
        (isDirty() || forceDirty) &&
        inFlight === 0 &&
        !saving
      );
    }

    function refreshButtons() {
      if (ui) ui.save.disabled = !canSave();
    }

    function setStatus(kind, content) {
      if (!ui) return;
      ui.status.className = `cfg-status ${kind}`;
      ui.status.replaceChildren();
      if (Array.isArray(content)) {
        const list = document.createElement("ul");
        for (const problem of content) list.appendChild(make("li", "", problem));
        ui.status.appendChild(list);
      } else ui.status.textContent = content;
    }

    function showResult(result) {
      const problems = Array.isArray(result.problems) ? result.problems : [];
      if (result.ok && !problems.length) {
        const summary = result.summary ?? {};
        const count = Array.isArray(summary[collection]) ? summary[collection].length : 0;
        setStatus(
          "ok",
          serverMode
            ? `Valid: ${count} server command${count === 1 ? "" : "s"}`
            : `Valid: ${count} launcher${count === 1 ? "" : "s"}; default ${summary.default ?? "not set"}`,
        );
      } else setStatus("bad", problems.length ? problems : ["Configuration is not valid."]);
    }

    function fieldLabel(node, key) {
      return node.title ?? key.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
    }

    function addHelp(parent, node) {
      if (node.description) parent.appendChild(make("span", "cfg-help", node.description));
    }

    function addFieldLabel(parent, node, key, required) {
      const label = make("label", "", fieldLabel(node, key));
      const requiredText = required ? make("span", "cfg-required", " · required") : null;
      if (requiredText) label.appendChild(requiredText);
      parent.appendChild(label);
      return label;
    }

    function renderRoot() {
      const root = make("div", "cfg-root");
      renderObjectProperties(schema, model, [], root, true);
      return root;
    }

    function renderObjectProperties(node, value, path, parent, root = false) {
      const required = new Set(node.required ?? []);
      for (const [key, child] of Object.entries(node.properties ?? {})) {
        if (child["x-editor-hidden"]) continue;
        const current = value?.[key];
        if (child["x-editor-collection"]) {
          const group = make("fieldset", "cfg-group");
          const legend = make("legend", "", fieldLabel(child, key));
          group.appendChild(legend);
          addHelp(group, child);
          group.appendChild(renderCollection(child, Array.isArray(current) ? current : [], [...path, key]));
          parent.appendChild(group);
        } else if (child.type === "object" && child.additionalProperties) {
          parent.appendChild(renderMapField(child, current ?? {}, [...path, key], key));
        } else if (child.type === "object") {
          const group = make("fieldset", "cfg-group");
          group.appendChild(make("legend", "", fieldLabel(child, key)));
          addHelp(group, child);
          renderObjectProperties(child, current ?? {}, [...path, key], group);
          parent.appendChild(group);
        } else {
          const wrapper = make("div", "cfg-field");
          if (!root && child.type === "array") {
            const label = make("div", "", fieldLabel(child, key));
            label.id = `${prefix}-label-${pathId([...path, key]).replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
            wrapper.appendChild(label);
            addHelp(wrapper, child);
            const control = renderSchemaControl(child, current, [...path, key], key, required.has(key));
            control.setAttribute("aria-labelledby", label.id);
            wrapper.appendChild(control);
          } else if (!root && child.oneOf) {
            wrapper.appendChild(renderSchemaControl(child, current, [...path, key], key, required.has(key)));
          } else {
            const label = addFieldLabel(wrapper, child, key, required.has(key));
            addHelp(wrapper, child);
            const control = renderSchemaControl(child, current, [...path, key], key, required.has(key));
            if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement) {
              control.id = `${prefix}-field-${pathId([...path, key]).replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
              label.htmlFor = control.id;
            }
            wrapper.appendChild(control);
          }
          parent.appendChild(wrapper);
        }
      }
    }

    function renderSchemaControl(node, value, path, key, required) {
      if (node.oneOf?.length) return renderChoice(node, value, path, key);
      if (node["x-editor"] === "launcher-default") return renderDefaultChoice(node, value, path);
      if (node.type === "array") return renderStringArray(node, Array.isArray(value) ? value : [], path);
      if (node.type === "string") {
        const input = make("input", "");
        input.type = "text";
        input.value = typeof value === "string" ? value : "";
        input.autocomplete = "off";
        input.spellcheck = false;
        input.required = required;
        if (node.pattern) input.pattern = node.pattern;
        if (node.minLength) input.minLength = node.minLength;
        input.dataset.path = pathId(path);
        input.dataset.focusPath = pathId(path);
        input.setAttribute("aria-label", fieldLabel(node, key));
        return input;
      }
      return make("span", "cfg-help", "This setting is not supported by the current form.");
    }

    function renderChoice(node, value, path, key) {
      const wrapper = make("fieldset", "cfg-choice");
      const legend = make("legend", "", fieldLabel(node, key));
      wrapper.appendChild(legend);
      addHelp(wrapper, node);
      const selected = node.oneOf.findIndex((candidate) =>
        candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
      );
      const select = document.createElement("select");
      select.dataset.choicePath = pathId(path);
      select.dataset.focusPath = pathId(path);
      select.setAttribute("aria-label", `${fieldLabel(node, key)} type`);
      for (const [index, branch] of node.oneOf.entries()) {
        const option = document.createElement("option");
        option.value = String(index);
        option.textContent = branch.title ?? `Option ${index + 1}`;
        option.selected = index === selected;
        select.appendChild(option);
      }
      wrapper.appendChild(select);
      if (selected >= 0 && node.oneOf[selected].type === "array") {
        const list = renderStringArray(node.oneOf[selected], value, path);
        list.setAttribute("aria-label", `${fieldLabel(node, key)} arguments`);
        wrapper.appendChild(list);
      }
      return wrapper;
    }

    function renderDefaultChoice(node, value, path) {
      const select = document.createElement("select");
      select.dataset.path = pathId(path);
      select.dataset.focusPath = pathId(path);
      select.setAttribute("aria-label", fieldLabel(node, "default"));
      const launchers = Array.isArray(model?.launchers) ? model.launchers : [];
      const currentIsPresent = launchers.some((launcher) => launcher?.id === value);
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = launchers.length ? "Choose a launcher…" : "Add a launcher first…";
      select.appendChild(placeholder);
      for (const launcher of launchers) {
        if (typeof launcher?.id !== "string" || !launcher.id) continue;
        const option = document.createElement("option");
        option.value = launcher.id;
        option.textContent = launcher.label || launcher.id;
        option.selected = launcher.id === value;
        select.appendChild(option);
      }
      if (value && !currentIsPresent) {
        const missing = document.createElement("option");
        missing.value = value;
        missing.textContent = `${value} (not configured)`;
        missing.selected = true;
        select.appendChild(missing);
      }
      return select;
    }

    function renderStringArray(node, items, path) {
      const wrapper = make("div", "cfg-array");
      wrapper.setAttribute("role", "group");
      const minItems = node.minItems ?? 0;
      const visibleItems = items.length ? items : minItems ? [""] : [];
      visibleItems.forEach((item, index) => {
        const row = make("div", "cfg-array-row");
        const input = make("input", "");
        input.type = "text";
        input.value = typeof item === "string" ? item : "";
        input.autocomplete = "off";
        input.spellcheck = false;
        input.dataset.path = pathId([...path, index]);
        input.dataset.focusPath = pathId([...path, index]);
        input.setAttribute("aria-label", `${path.at(-1) === "command" ? "Argument" : "Value"} ${index + 1}`);
        const itemSchema = index === 0 ? (node.prefixItems?.[0] ?? node.items) : node.items;
        if (itemSchema?.minLength) input.minLength = itemSchema.minLength;
        if (itemSchema?.pattern) input.pattern = itemSchema.pattern;
        row.appendChild(input);
        const remove = makeButton("Remove", "remove");
        remove.dataset.action = "remove-array-item";
        remove.dataset.path = pathId(path);
        remove.dataset.index = String(index);
        remove.setAttribute("aria-label", `Remove ${path.at(-1) === "command" ? "argument" : "value"} ${index + 1}`);
        remove.disabled = visibleItems.length <= minItems;
        row.appendChild(remove);
        wrapper.appendChild(row);
      });
      const actions = make("div", "cfg-actions");
      const add = makeButton(path.at(-1) === "command" ? "Add argument" : "Add value");
      add.dataset.action = "add-array-item";
      add.dataset.path = pathId(path);
      actions.appendChild(add);
      wrapper.appendChild(actions);
      return wrapper;
    }

    function renderMapField(node, value, path, key) {
      const wrapper = make("div", "cfg-field");
      const label = addFieldLabel(wrapper, node, key, false);
      addHelp(wrapper, node);
      const map = make("div", "cfg-map");
      label.id = `${prefix}-map-${pathId(path).replaceAll(/[^a-zA-Z0-9_-]/g, "-")}`;
      map.setAttribute("role", "group");
      map.setAttribute("aria-labelledby", label.id);
      map.dataset.mapPath = pathId(path);
      const entries = Object.entries(value && typeof value === "object" ? value : {});
      if (!entries.length) entries.push(["", ""]);
      entries.forEach(([name, val], index) => {
        map.appendChild(renderMapRow(path, name, val, index, node));
      });
      wrapper.appendChild(map);
      const actions = make("div", "cfg-actions");
      const add = makeButton("Add variable");
      add.dataset.action = "add-map-item";
      add.dataset.path = pathId(path);
      actions.appendChild(add);
      wrapper.appendChild(actions);
      return wrapper;
    }

    function renderMapRow(path, name, value, index, node) {
      const row = make("div", "cfg-map-row");
      row.dataset.mapRow = "true";
      const nameInput = make("input", "cfg-map-name");
      nameInput.type = "text";
      nameInput.value = name;
      nameInput.autocomplete = "off";
      nameInput.spellcheck = false;
      nameInput.placeholder = "VARIABLE_NAME";
      nameInput.dataset.mapName = "true";
      nameInput.dataset.focusPath = pathId([...path, `name-${index}`]);
      nameInput.setAttribute("aria-label", `Environment variable name ${index + 1}`);
      const keyPattern = node.propertyNames?.pattern;
      if (keyPattern) nameInput.pattern = keyPattern;
      const valueInput = make("input", "cfg-map-value");
      valueInput.type = "text";
      valueInput.value = typeof value === "string" ? value : "";
      valueInput.autocomplete = "off";
      valueInput.spellcheck = false;
      valueInput.placeholder = "Value";
      valueInput.dataset.mapValue = "true";
      valueInput.dataset.focusPath = pathId([...path, `value-${index}`]);
      valueInput.setAttribute("aria-label", `Environment variable value ${index + 1}`);
      row.append(nameInput, valueInput);
      const remove = makeButton("Remove", "remove");
      remove.dataset.action = "remove-map-item";
      remove.dataset.path = pathId(path);
      remove.dataset.index = String(index);
      remove.setAttribute("aria-label", `Remove environment variable ${index + 1}`);
      row.appendChild(remove);
      return row;
    }

    function renderCollection(node, items, path) {
      const wrapper = make("div", "cfg-collection");
      if (!items.length) {
        wrapper.appendChild(
          make("div", "cfg-help", serverMode ? "No server commands configured yet." : "No launchers configured yet."),
        );
      }
      items.forEach((item, index) => {
        const card = make("section", "cfg-card");
        card.setAttribute("aria-label", `${fieldLabel(node.items ?? {}, collection.slice(0, -1))} ${index + 1}`);
        const cardHead = make("div", "cfg-card-head");
        const itemName = item?.label || item?.id || `${serverMode ? "Server command" : "Launcher"} ${index + 1}`;
        cardHead.appendChild(make("div", "cfg-card-title", itemName));
        const remove = makeButton("Remove", "remove");
        remove.dataset.action = "remove-collection-item";
        remove.dataset.path = pathId(path);
        remove.dataset.index = String(index);
        remove.setAttribute("aria-label", `Remove ${serverMode ? "server command" : "launcher"} ${itemName}`);
        cardHead.appendChild(remove);
        card.appendChild(cardHead);
        const fields = make("div", "cfg-grid");
        renderObjectProperties(node.items ?? {}, item, [...path, index], fields);
        card.appendChild(fields);
        wrapper.appendChild(card);
      });
      const actions = make("div", "cfg-actions");
      const exampleSelect = document.createElement("select");
      exampleSelect.setAttribute("aria-label", "Starter example");
      exampleSelect.dataset.example = pathId(path);
      const placeholder = document.createElement("option");
      placeholder.value = "";
      placeholder.textContent = "Starter example…";
      exampleSelect.appendChild(placeholder);
      for (const example of examples) {
        const option = document.createElement("option");
        option.value = example.value;
        option.textContent = example.label;
        exampleSelect.appendChild(option);
      }
      const addExample = makeButton("Add example");
      addExample.disabled = true;
      addExample.dataset.action = "add-example";
      addExample.dataset.path = pathId(path);
      actions.append(exampleSelect, addExample);
      const add = makeButton(serverMode ? "Add server command" : "Add launcher", "primary");
      add.dataset.action = "add-collection-item";
      add.dataset.path = pathId(path);
      actions.appendChild(add);
      wrapper.appendChild(actions);
      return wrapper;
    }

    function render() {
      if (!ui || !schema || !model) return;
      ui.form.replaceChildren(renderRoot());
      renderUnsupportedNotice();
      refreshButtons();
    }

    function focusPath(path) {
      if (!ui) return;
      const id = pathId(path);
      const target = [...ui.form.querySelectorAll("[data-focus-path]")].find((node) => node.dataset.focusPath === id);
      if (target instanceof HTMLElement) target.focus();
    }

    function onFormInput(event) {
      const target = event.target;
      if (!(target instanceof HTMLInputElement)) return;
      if (target.dataset.path) {
        const path = JSON.parse(target.dataset.path);
        const oldValue = getAtPath(path);
        setAtPath(path, target.value);
        if (path.length === 3 && path[0] === collection && path[2] === "id") {
          const index = path[1];
          if (!serverMode) {
            if (model.default === oldValue || !model[collection].some((item) => item?.id === model.default))
              model.default = target.value;
            syncDefaultSelect();
          }
          const cardTitle = target.closest(".cfg-card")?.querySelector(".cfg-card-title");
          if (cardTitle)
            cardTitle.textContent =
              model[collection][index]?.label ||
              target.value ||
              `${serverMode ? "Server command" : "Launcher"} ${Number(index) + 1}`;
        } else if (path.length === 3 && path[0] === collection && path[2] === "label") {
          const index = path[1];
          if (!serverMode) syncDefaultSelect();
          const cardTitle = target.closest(".cfg-card")?.querySelector(".cfg-card-title");
          if (cardTitle)
            cardTitle.textContent =
              target.value ||
              model[collection][index]?.id ||
              `${serverMode ? "Server command" : "Launcher"} ${Number(index) + 1}`;
        }
      } else if (target.dataset.mapName || target.dataset.mapValue) {
        updateMapFromForm(target);
      }
      onInput();
    }

    function onFormChange(event) {
      const target = event.target;
      if (!(target instanceof HTMLSelectElement)) return;
      if (target.dataset.example) {
        const addButton = target.nextElementSibling;
        if (addButton instanceof HTMLButtonElement) addButton.disabled = !target.value;
        return;
      }
      if (target.dataset.choicePath) {
        const path = JSON.parse(target.dataset.choicePath);
        const node = getSchemaAtPath(path);
        const branch = node?.oneOf?.[Number(target.value)];
        if (!branch) return;
        setAtPath(path, schemaDefault(branch));
        render();
        if (branch.type === "array") focusPath([...path, 0]);
        else focusPath(path);
        onInput();
      } else if (target.dataset.path) {
        setAtPath(JSON.parse(target.dataset.path), target.value);
        onInput();
      }
    }

    function getSchemaAtPath(path) {
      let node = schema;
      for (const part of path) {
        if (typeof part === "number") {
          node = node?.oneOf?.find((candidate) => candidate.type === "array") ?? node;
          node = node?.items ?? {};
        } else node = node?.properties?.[part] ?? node?.items ?? {};
      }
      return node;
    }

    function updateMapFromForm(target) {
      const map = target.closest(".cfg-map");
      if (!map) return;
      const path = JSON.parse(map.dataset.mapPath);
      const next = Object.create(null);
      for (const row of map.querySelectorAll(".cfg-map-row")) {
        const name = row.querySelector("[data-map-name]").value.trim();
        const value = row.querySelector("[data-map-value]").value;
        if (name) next[name] = value;
      }
      setAtPath(path, next);
    }

    function syncDefaultSelect() {
      const current = model.default;
      const select = [...(ui?.form.querySelectorAll("[data-path]") ?? [])].find(
        (node) => node.dataset.path === pathId(["default"]),
      );
      if (!(select instanceof HTMLSelectElement)) return;
      const replacement = renderDefaultChoice(schema.properties.default, current, ["default"]);
      replacement.id = select.id;
      select.replaceWith(replacement);
    }

    function onFormClick(event) {
      const button = event.target instanceof Element ? event.target.closest("button[data-action]") : null;
      if (!button || !ui) return;
      const path = JSON.parse(button.dataset.path);
      const index = Number(button.dataset.index);
      const action = button.dataset.action;
      if (action === "add-example") {
        const choice = ui.form.querySelector(`[data-example='${pathId(path)}']`)?.value;
        const template = examples.find((example) => example.value === choice)?.config;
        if (!template) return;
        const item = structuredClone(template);
        const list = getAtPath(path);
        const baseId = item.id;
        let suffix = 2;
        while (list.some((current) => current?.id === item.id)) item.id = `${baseId}-${suffix++}`;
        list.push(item);
        if (!serverMode && !list.some((current) => current?.id === model.default)) model.default = item.id;
        render();
        focusPath([...path, list.length - 1, "id"]);
      } else if (action === "add-collection-item") {
        const node = getSchemaAtPath(path);
        const list = getAtPath(path);
        list.push(newItem(node.items));
        render();
        focusPath([...path, list.length - 1, "id"]);
      } else if (action === "remove-collection-item") {
        const removed = getAtPath(path)[index];
        getAtPath(path).splice(index, 1);
        if (!serverMode && model.default === removed?.id) model.default = getAtPath(path)[0]?.id ?? "";
        render();
        const nextIndex = Math.min(index, getAtPath(path).length - 1);
        if (nextIndex >= 0) focusPath([...path, nextIndex, "id"]);
        else ui.form.querySelector(`[data-action='add-collection-item'][data-path='${pathId(path)}']`)?.focus();
      } else if (action === "add-array-item") {
        const list = getAtPath(path);
        list.push("");
        render();
        focusPath([...path, list.length - 1]);
      } else if (action === "remove-array-item") {
        getAtPath(path).splice(index, 1);
        render();
        const remaining = getAtPath(path);
        if (remaining.length) focusPath([...path, Math.min(index, remaining.length - 1)]);
        else ui.form.querySelector(`[data-action='add-array-item'][data-path='${pathId(path)}']`)?.focus();
      } else if (action === "add-map-item") {
        const map = ui.form.querySelector(`[data-map-path='${pathId(path)}']`);
        const rows = map.querySelectorAll(".cfg-map-row");
        const rowIndex = rows.length;
        map.appendChild(renderMapRow(path, "", "", rowIndex, getSchemaAtPath(path)));
        map.querySelectorAll(".cfg-map-row")[rowIndex].querySelector("[data-map-name]").focus();
      } else if (action === "remove-map-item") {
        const map = button.closest(".cfg-map");
        button.closest(".cfg-map-row").remove();
        if (!map.querySelector(".cfg-map-row")) map.appendChild(renderMapRow(path, "", "", 0, getSchemaAtPath(path)));
        const focus = map.querySelector("[data-map-name]");
        focus?.focus();
        updateMapFromForm(focus);
      }
      onInput();
    }

    function newItem(node) {
      const item = schemaDefault(node);
      if (item && typeof item === "object" && !Array.isArray(item)) {
        for (const [key, child] of Object.entries(node.properties ?? {})) {
          if (Object.hasOwn(item, key)) continue;
          item[key] = schemaDefault(child);
        }
      }
      return item;
    }

    function localProblems() {
      const problems = [];
      for (const map of ui.form.querySelectorAll(".cfg-map")) {
        const pattern = getSchemaAtPath(JSON.parse(map.dataset.mapPath))?.propertyNames?.pattern;
        const seen = new Set();
        for (const row of map.querySelectorAll(".cfg-map-row")) {
          const name = row.querySelector("[data-map-name]").value.trim();
          const value = row.querySelector("[data-map-value]").value;
          if (!name && value) problems.push("Enter a name for each environment variable.");
          if (!name) continue;
          if (pattern && !new RegExp(pattern).test(name))
            problems.push(`Environment variable name “${name}” is not valid.`);
          if (seen.has(name)) problems.push(`Environment variable “${name}” is listed more than once.`);
          seen.add(name);
        }
      }
      return [...new Set(problems)];
    }

    function unsupportedPaths(node, value, path = []) {
      if (!node || !value || typeof value !== "object") return [];
      if (node.oneOf?.length) {
        const branch = node.oneOf.find((candidate) =>
          candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
        );
        return branch ? unsupportedPaths(branch, value, path) : [];
      }
      if (node.type === "array" && Array.isArray(value))
        return value.flatMap((item, index) => unsupportedPaths(node.items ?? {}, item, [...path, index]));
      if (node.type !== "object" || Array.isArray(value)) return [];
      const paths = [];
      for (const [key, item] of Object.entries(value)) {
        const child = node.properties?.[key] ?? (node.additionalProperties ? node.additionalProperties : null);
        if (!child) paths.push([...path, key]);
        else paths.push(...unsupportedPaths(child, item, [...path, key]));
      }
      return paths;
    }

    function pruned(node, value) {
      if (node.oneOf?.length) {
        const branch = node.oneOf.find((candidate) =>
          candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
        );
        return branch ? pruned(branch, value) : value;
      }
      if (node.type === "array" && Array.isArray(value)) return value.map((item) => pruned(node.items ?? {}, item));
      if (node.type !== "object" || !value || typeof value !== "object" || Array.isArray(value)) return value;
      const output = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        const child = node.properties?.[key] ?? node.additionalProperties;
        if (child) output[key] = pruned(child, item);
      }
      return output;
    }

    function renderUnsupportedNotice() {
      if (!ui) return;
      const paths = unsupportedPaths(schema, model);
      ui.alert.replaceChildren();
      if (!paths.length) {
        ui.alert.hidden = true;
        return;
      }
      ui.alert.hidden = false;
      const paragraph = make(
        "p",
        "",
        `This file contains ${paths.length} setting${paths.length === 1 ? "" : "s"} not supported by this configuration schema. Remove them to save.`,
      );
      ui.alert.appendChild(paragraph);
      const names = paths
        .slice(0, 5)
        .map((path) => path.join(" → "))
        .join(", ");
      ui.alert.appendChild(make("p", "cfg-help", names + (paths.length > 5 ? " and more" : "")));
      const remove = makeButton("Remove unsupported settings");
      remove.addEventListener("click", () => {
        model = pruned(schema, model);
        forceDirty = true;
        render();
        onInput();
      });
      ui.alert.appendChild(remove);
    }

    function shapeProblems(node, value, path = []) {
      if (value === undefined) return [];
      if (node.oneOf?.length) {
        const branch = node.oneOf.find((candidate) =>
          candidate.type === "null" ? value === null : candidate.type === "array" && Array.isArray(value),
        );
        return branch ? shapeProblems(branch, value, path) : [path.join(" → ") || "configuration"];
      }
      if (node.type === "object") {
        if (!value || typeof value !== "object" || Array.isArray(value)) return [path.join(" → ") || "configuration"];
        return Object.entries(value).flatMap(([key, item]) => {
          const child = node.properties?.[key] ?? node.additionalProperties;
          return child ? shapeProblems(child, item, [...path, key]) : [];
        });
      }
      if (node.type === "array") {
        if (!Array.isArray(value)) return [path.join(" → ") || "configuration"];
        return value.flatMap((item, index) => shapeProblems(node.items ?? {}, item, [...path, index]));
      }
      if (node.type === "string" && typeof value !== "string") return [path.join(" → ") || "configuration"];
      if (node.type === "null" && value !== null) return [path.join(" → ") || "configuration"];
      return [];
    }

    function showRecovery(message, actionLabel, action) {
      if (!ui) return;
      recoveryNeedsReset = true;
      ui.recovery.hidden = false;
      ui.recovery.replaceChildren(make("p", "", message));
      const acknowledge = makeButton(actionLabel);
      acknowledge.addEventListener("click", () => {
        recoveryNeedsReset = false;
        forceDirty = true;
        ui.recovery.hidden = true;
        action?.();
        onInput();
      });
      ui.recovery.appendChild(acknowledge);
    }

    function postJson(url, payload) {
      return fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    }

    async function validateNow() {
      if (!ui || !schema || recoveryNeedsReset) return;
      const current = snapshot();
      const mine = ++seq;
      const generation = gen;
      const local = localProblems();
      if (local.length) {
        validatedSnapshot = null;
        validOk = false;
        setStatus("bad", local);
        refreshButtons();
        return;
      }
      inFlight++;
      refreshButtons();
      try {
        const text = `${JSON.stringify(documentForSave(), null, 2)}\n`;
        const response = await postJson(`${endpoint}/validate?${query}`, { text });
        const result = await response.json();
        if (generation !== gen || mine !== seq || !ui) return;
        if (!response.ok && !Array.isArray(result.problems)) {
          validOk = false;
          validatedSnapshot = null;
          setStatus("bad", [result.error ?? `Validation failed (HTTP ${response.status}).`]);
        } else {
          validOk = !!result.ok;
          validatedSnapshot = current;
          showResult(result);
        }
      } catch (error) {
        if (generation !== gen || mine !== seq) return;
        validOk = false;
        validatedSnapshot = null;
        setStatus("bad", [`Could not reach the cockpit server to validate: ${errorText(error)}`]);
      } finally {
        if (generation === gen) {
          inFlight--;
          refreshButtons();
        }
      }
    }

    function errorText(error) {
      return error instanceof Error ? error.message : String(error);
    }

    function onInput() {
      if (!ui) return;
      seq++;
      validOk = false;
      validatedSnapshot = null;
      setStatus(
        "pending",
        recoveryNeedsReset ? "Review the configuration notice before validation." : "Validation pending…",
      );
      refreshButtons();
      clearTimeout(timer);
      timer = window.setTimeout(() => void validateNow(), validateDelay);
    }

    function onReset() {
      if (!ui || !schema) return;
      try {
        model = hydrate(schema, JSON.parse(defaultText));
      } catch {
        setStatus("bad", ["The default configuration is unavailable."]);
        return;
      }
      recoveryNeedsReset = false;
      ui.recovery.hidden = true;
      forceDirty = true;
      render();
      ui.form.querySelector("input, select, button")?.focus();
      onInput();
    }

    function requestClose() {
      if (!ui || saving) return;
      if ((isDirty() || forceDirty) && !window.confirm(`Discard unsaved changes to ${title.toLowerCase()}?`)) return;
      ui.dialog.close();
    }

    function onClosed() {
      if (ui?.dialog.open) return;
      clearTimeout(timer);
      seq++;
      gen++;
      const focusTarget = opener;
      opener = null;
      if (focusTarget instanceof HTMLElement && document.contains(focusTarget)) focusTarget.focus();
    }

    async function doSave() {
      if (!ui || !canSave()) return;
      const text = `${JSON.stringify(documentForSave(), null, 2)}\n`;
      const generation = gen;
      saving = true;
      seq++;
      clearTimeout(timer);
      ui.form.inert = true;
      ui.reset.disabled = true;
      ui.close.disabled = true;
      refreshButtons();
      setStatus("pending", "Saving…");
      try {
        const response = await postJson(`${endpoint}?${query}`, { text });
        const result = await response.json().catch(() => ({}));
        if (response.ok && result.saved) {
          if (generation !== gen) {
            window.dispatchEvent(new CustomEvent(savedEvent));
            return;
          }
          loadedSnapshot = snapshot();
          forceDirty = false;
          saving = false;
          ui.dialog.close();
          window.dispatchEvent(new CustomEvent(savedEvent));
          return;
        }
        if (generation !== gen) return;
        validOk = false;
        validatedSnapshot = null;
        if (Array.isArray(result.problems) && result.problems.length) showResult(result);
        else setStatus("bad", [result.error ?? `Save failed (HTTP ${response.status}).`]);
      } catch (error) {
        if (generation !== gen) return;
        setStatus("bad", [`Could not reach the cockpit server to save: ${errorText(error)}`]);
      } finally {
        if (generation === gen) {
          saving = false;
          ui.form.inert = false;
          ui.reset.disabled = false;
          ui.close.disabled = false;
          refreshButtons();
        }
      }
    }

    function showBlocked(message) {
      if (!ui) return;
      ui.alert.hidden = false;
      ui.alert.replaceChildren(make("p", "", message));
      ui.body.hidden = true;
      ui.save.hidden = true;
      ui.reset.hidden = true;
      ui.close.focus();
    }

    function parseDocument(text, fallBackText) {
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        throw new Error("The top level must be an object.");
      const fallback = JSON.parse(fallBackText);
      return { ...fallback, ...parsed };
    }

    async function open() {
      if (!ui) build();
      if (!ui || ui.dialog.open) return;
      clearTimeout(timer);
      opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      schema = null;
      model = null;
      defaultText = "";
      loadedSnapshot = "";
      forceDirty = false;
      recoveryNeedsReset = false;
      validOk = false;
      validatedSnapshot = null;
      inFlight = 0;
      saving = false;
      seq++;
      const generation = ++gen;
      ui.alert.hidden = true;
      ui.recovery.hidden = true;
      ui.body.hidden = false;
      ui.form.inert = false;
      ui.save.hidden = false;
      ui.reset.hidden = false;
      ui.reset.disabled = false;
      ui.close.disabled = false;
      ui.isNew.hidden = true;
      ui.path.textContent = "Loading…";
      ui.form.replaceChildren();
      setStatus("pending", "Loading configuration…");
      refreshButtons();
      ui.dialog.showModal();
      try {
        const response = await fetch(`${endpoint}?${query}`);
        const state = await response.json().catch(() => ({}));
        if (!ui || generation !== gen) return;
        if (!response.ok) {
          ui.path.textContent = "";
          showBlocked(state.error ?? `Could not load configuration (HTTP ${response.status}).`);
          return;
        }
        if (!state.schema || typeof state.schema !== "object") {
          showBlocked("The cockpit server did not provide a configuration schema.");
          return;
        }
        schema = state.schema;
        defaultText = state.defaultText ?? "{}";
        ui.path.textContent = state.path ?? "";
        ui.isNew.hidden = !!state.exists;
        forceDirty = !state.exists;
        try {
          const parsed = parseDocument(state.text ?? defaultText, defaultText);
          const mismatches = shapeProblems(schema, parsed);
          model = hydrate(schema, parsed);
          if (state.tooLarge) {
            showRecovery(
              `This file is larger than the in-app editor limit (${64 * 1024} bytes). The form shows defaults; choosing them lets you replace the file without editing JSON.`,
              "Use defaults",
            );
          } else if (mismatches.length) {
            showRecovery(
              `Some values do not match this configuration schema and are shown as defaults: ${mismatches.slice(0, 5).join(", ")}${mismatches.length > 5 ? ", and more" : ""}. Review the fields before saving.`,
              "Use displayed values",
            );
          } else recoveryNeedsReset = false;
        } catch (error) {
          model = hydrate(schema, JSON.parse(defaultText));
          showRecovery(
            `This configuration cannot be shown as fields (${errorText(error)}). Choose defaults to replace it.`,
            "Reset to defaults",
            () => {
              model = hydrate(schema, JSON.parse(defaultText));
              render();
            },
          );
        }
        render();
        loadedSnapshot = snapshot();
        ui.form.querySelector("input, select, button")?.focus();
        if (recoveryNeedsReset) setStatus("bad", ["Choose the recovery action above before saving."]);
        else await validateNow();
      } catch (error) {
        if (!ui || generation !== gen) return;
        ui.path.textContent = "";
        showBlocked(`Could not reach the cockpit server: ${errorText(error)}`);
      }
    }

    Object.assign(window, {
      [serverMode ? "CockpitServerConfigEditor" : "CockpitConfigEditor"]: { open },
    });
  }
})();
