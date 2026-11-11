// Accessible modal for values used by launcher argument templates.
import { el } from "./dom.js";

let serial = 0;

/**
 * Ask for each named template value. Closing or pressing Esc cancels the launch.
 * @param {string} launcherLabel
 * @param {string[]} names
 * @param {() => HTMLElement | null} [returnFocus]
 * @param {{clientSuggestions?: string[], clientFeedReady?: boolean, clientFeedStale?: boolean}} [cw]
 * @returns {Promise<Record<string, string> | null>}
 */
export function askLaunchInputs(launcherLabel, names, returnFocus = () => null, cw = {}) {
  if (!names.length) return Promise.resolve({});
  const suggestions = [...new Set(cw.clientSuggestions ?? [])].sort();
  const asksForClient = names.includes("client");
  return new Promise((resolve) => {
    const dialog = /** @type {HTMLDialogElement} */ (el("dialog", "launch-values"));
    const form = el("form", "launch-values-form");
    const title = el("h2", "launch-values-title", `Launch ${launcherLabel}`);
    title.id = `launch-values-title-${++serial}`;
    dialog.setAttribute("aria-labelledby", title.id);
    const message = asksForClient
      ? suggestions.length
        ? `${cw.clientFeedStale ? "Last known cw clients are shown; the feed is stale." : "cw client names are available as suggestions."} Type or choose a suggestion.`
        : cw.clientFeedReady
          ? "cw has no client names to suggest. Type a client name."
          : "cw client suggestions are unavailable. Type a client name."
      : "Enter each value.";
    const hint = el(
      "p",
      "launch-values-hint",
      `${message} Values are passed directly to the program without shell expansion.`,
    );
    hint.id = `launch-values-hint-${serial}`;
    form.append(title, hint);

    /** @type {{name: string, input: HTMLInputElement}[]} */
    const fields = [];
    const group = el("div", "launch-values-fields");
    for (const name of names) {
      const id = `launch-value-${serial}-${fields.length}`;
      const labelText = name.replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
      const field = el("div", "launch-values-field");
      const label = el("label", "launch-values-label", labelText);
      label.htmlFor = id;
      const input = /** @type {HTMLInputElement} */ (el("input", "launch-values-value"));
      input.id = id;
      input.name = name;
      input.type = "text";
      input.required = true;
      input.maxLength = 4096;
      input.placeholder = name === "client" && suggestions.length ? "Type or choose a cw client" : "Enter a value";
      input.setAttribute("aria-describedby", hint.id);
      if (name === "client" && suggestions.length) {
        const list = /** @type {HTMLDataListElement} */ (el("datalist", ""));
        list.id = `launch-client-suggestions-${serial}`;
        list.append(
          ...suggestions.map((value) => {
            const option = /** @type {HTMLOptionElement} */ (el("option", ""));
            option.value = value;
            return option;
          }),
        );
        input.setAttribute("list", list.id);
        field.append(label, input, list);
      } else {
        field.append(label, input);
      }
      fields.push({ name, input });
      group.append(field);
    }
    form.append(group);

    const actions = el("div", "launch-values-actions");
    const cancel = /** @type {HTMLButtonElement} */ (el("button", "launch-values-btn", "Cancel"));
    cancel.type = "button";
    cancel.addEventListener("click", () => dialog.close("cancel"));
    const submit = /** @type {HTMLButtonElement} */ (el("button", "launch-values-btn launch-values-primary", "Launch"));
    submit.type = "submit";
    actions.append(cancel, submit);
    form.append(actions);
    dialog.append(form);

    /** @type {Record<string, string> | null} */
    let result = null;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      result = Object.fromEntries(fields.map(({ name, input }) => [name, input.value]));
      dialog.close("launch");
    });
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        if (result === null) returnFocus()?.focus();
        resolve(result);
      },
      { once: true },
    );
    document.body.append(dialog);
    dialog.showModal();
    fields[0]?.input.focus();
  });
}
