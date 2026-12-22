// A yes/no question in the shared modal (launch-inputs.css). The safe answer has focus, and Esc is the
// same answer. On that answer, focus goes back to where it was. It answers at the click or the Esc
// keydown, not on the dialog's "close" event: that event is a queued task, so a caller asking again in
// between (a quit) would still be handed the question that was just answered.
import { el } from "./dom.js";

let serial = 0;

/**
 * @param {{ title: string, body: string, keepLabel: string, confirmLabel: string, host?: Element }} question
 *   confirmLabel names the answer that goes ahead; it is shown as the dangerous one. host is where
 *   the question is mounted: pass an open modal so its own key listeners still see the keys.
 * @returns {Promise<boolean>} whether the operator went ahead
 */
export function confirmDialog({ title, body, keepLabel, confirmLabel, host = document.body }) {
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
    let settled = false;
    const settle = (/** @type {boolean} */ confirmed) => {
      if (settled) return;
      settled = true;
      dialog.close();
      dialog.remove();
      if (!confirmed && returnTo instanceof HTMLElement) returnTo.focus();
      resolve(confirmed);
    };
    keep.addEventListener("click", () => settle(false));
    go.addEventListener("click", () => settle(true));
    // Esc is taken here: left to travel, a host's keydown would cancel the native close.
    dialog.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      settle(false);
    });
    // Closed some other way (the native cancel, or the caller's own close()): the safe answer.
    dialog.addEventListener("close", () => settle(false), { once: true });
    actions.append(keep, go);
    form.append(heading, text, actions);
    dialog.append(form);
    host.append(dialog);
    dialog.showModal();
    keep.focus();
  });
}
