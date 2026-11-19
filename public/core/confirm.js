// A yes/no question in the shared modal (launch-inputs.css). The safe answer has focus, and Esc is the
// same answer. On that answer, focus goes back to where it was.
import { el } from "./dom.js";

let serial = 0;

/**
 * @param {{ title: string, body: string, keepLabel: string, confirmLabel: string }} question
 *   confirmLabel names the answer that goes ahead; it is shown as the dangerous one.
 * @returns {Promise<boolean>} whether the operator went ahead
 */
export function confirmDialog({ title, body, keepLabel, confirmLabel }) {
  const returnTo = document.activeElement;
  return new Promise((resolve) => {
    const dialog = /** @type {HTMLDialogElement} */ (el("dialog", "launch-values"));
    const form = el("div", "launch-values-form");
    const heading = el("h2", "launch-values-title", title);
    const text = el("p", "launch-values-hint", body);
    heading.id = `confirm-title-${++serial}`;
    text.id = `confirm-text-${serial}`;
    dialog.setAttribute("aria-labelledby", heading.id);
    dialog.setAttribute("aria-describedby", text.id);
    const actions = el("div", "launch-values-actions");
    const keep = /** @type {HTMLButtonElement} */ (el("button", "launch-values-btn launch-values-primary", keepLabel));
    const go = /** @type {HTMLButtonElement} */ (el("button", "launch-values-btn launch-values-danger", confirmLabel));
    keep.type = "button";
    go.type = "button";
    let confirmed = false;
    keep.addEventListener("click", () => dialog.close());
    go.addEventListener("click", () => {
      confirmed = true;
      dialog.close();
    });
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        if (!confirmed && returnTo instanceof HTMLElement) returnTo.focus();
        resolve(confirmed);
      },
      { once: true },
    );
    actions.append(keep, go);
    form.append(heading, text, actions);
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    keep.focus();
  });
}
