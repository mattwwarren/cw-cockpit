import { el } from "../core/dom.js";
import { state } from "../core/state.js";
import { PREVIEW_CODES } from "../lib/kinds.js";
import { resolvePreviewPath } from "../lib/preview-links.js";
import { problemText } from "../lib/preview-problems.js";

export function askFile(load, open) {
  if (document.querySelector("dialog[open]")) return;
  const root = state.launchInfo.root;
  const dialog = el("dialog", "launch-values");
  dialog.setAttribute("aria-labelledby", "open-file-title");
  const form = el("form", "launch-values-form");
  const title = el("h2", "launch-values-title", "Open file");
  title.id = "open-file-title";
  const hint = el(
    "p",
    "launch-values-hint",
    `Preview Markdown or HTML. Enter an absolute path inside the workspace or a path relative to ${root || "the workspace root"}.`,
  );
  hint.id = "open-file-hint";
  const label = el("label", "launch-values-field");
  const input = el("input", "launch-values-value");
  input.required = true;
  input.spellcheck = false;
  input.placeholder = "docs/report.md";
  input.setAttribute("aria-describedby", "open-file-hint open-file-error");
  label.append(el("span", "launch-values-label", "File path"), input);
  const error = el("p", "launch-values-hint");
  error.id = "open-file-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const actions = el("div", "launch-values-actions");
  const cancel = el("button", "launch-values-btn", "Cancel");
  cancel.type = "button";
  cancel.onclick = () => dialog.close();
  const submit = el("button", "launch-values-btn launch-values-primary", "Open");
  actions.append(cancel, submit);
  form.append(title, hint, label, error, actions);
  dialog.append(form);
  input.oninput = () => {
    error.hidden = true;
    input.removeAttribute("aria-invalid");
  };
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const path = resolvePreviewPath(input.value.trim(), root);
    input.readOnly = submit.disabled = true;
    submit.textContent = "Opening…";
    const result = path ? await load(path) : null;
    if (!dialog.open) return;
    if (result?.ok) {
      dialog.close();
      open({ path, initial: result.body });
      return;
    }
    const code = result?.body.code;
    error.textContent = !result
      ? "Enter an absolute or workspace-relative file path."
      : code === PREVIEW_CODES.NOT_FOUND
        ? "File not found. Check the path and try again."
        : code === "network"
          ? "Server unavailable. Try again."
          : problemText(code, { path, root });
    error.hidden = false;
    input.readOnly = submit.disabled = false;
    submit.textContent = "Open";
    input.setAttribute("aria-invalid", "true");
    input.focus();
  };
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  input.focus();
}
