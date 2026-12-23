// The config editor: a dialog with a list of launchers (or server commands) on the left and the
// form for the selected one on the right. This file builds the dialog, wires the list, the form and
// the server together, and owns closing (with a guard for unsaved changes) and focus return.
import { confirmDialog } from "../../core/confirm.js";
import { el } from "../../core/dom.js";
import { plural } from "../../lib/values.js";
import { createDetail } from "./detail.js";
import { button, uid } from "./fields.js";
import { cancelCapture } from "./key-capture.js";
import { createList } from "./list.js";
import { createEditorState } from "./state.js";
import { createSync } from "./sync.js";

/** @type {HTMLDialogElement | null} */
let openDialog = null;
/** @type {{ askToDiscard: () => Promise<boolean> | null } | null} */
let exitGuard = null;

/**
 * The app is about to quit, restart or close its window. Null when no editor holds unsaved changes;
 * otherwise shows the editor's "Discard changes?" question (or reuses the one already on screen) and
 * resolves to whether the operator chose Discard.
 * @returns {Promise<boolean> | null}
 */
export function askToDiscardForExit() {
  return exitGuard?.askToDiscard() ?? null;
}

const WIDE = "(min-width: 720px)";

/**
 * Opens the editor. Focus goes back to `returnFocus` when it closes.
 * @param {{ mode: import("../../lib/config-doc.js").ModeName, returnFocus?: Element | null }} opts
 */
export function openConfigEditor({ mode: modeName, returnFocus = document.activeElement }) {
  if (openDialog?.isConnected) return;
  const editor = createEditorState(modeName);
  const sync = createSync(editor);
  const { mode } = editor.s;

  // ---- parts ----
  const titleId = uid("ce-title");
  const dialog = el("dialog", "ce");
  dialog.setAttribute("aria-labelledby", titleId);

  const heading = el("h2", "ce-title");
  const titleText = el("span", "", mode.title);
  titleText.id = titleId;
  const dirtyMark = el("span", "ce-dirty", "Unsaved changes");
  dirtyMark.hidden = true;
  heading.append(titleText, dirtyMark);
  const pathLine = el("p", "ce-path mono");
  const header = el("header", "ce-head");
  header.append(heading, pathLine);

  const banner = el("div", "ce-banner");
  banner.hidden = true;
  const body = el("div", "ce-body");
  body.dataset.view = "list";
  const blocked = el("p", "ce-blocked");
  blocked.hidden = true;

  const detail = createDetail(editor, {
    onBack() {
      editor.showView("list");
      list.focusSelected();
    },
  });
  const list = createList(editor, {
    onOpenForm(how) {
      if (how === "key" || !matchMedia(WIDE).matches) {
        editor.showView("detail");
        detail.focusFirst();
      }
    },
    onAdded: () => detail.focusFirst(true),
  });
  body.append(list.root, detail.root);

  // The visible status changes with every validation cycle; screen readers are told only about results.
  const status = el("div", "ce-status");
  const live = el("div", "sr-only");
  live.setAttribute("role", "status");
  let announced = "";
  /** @param {string} text */
  const announce = (text) => {
    if (!text || text === announced) return;
    announced = text;
    live.textContent = text;
  };
  // A transient state ("Checking…", no result yet) forgets the last announcement, so a result that
  // comes back after an edit is said again.
  const forgetAnnouncement = () => {
    announced = "";
    live.textContent = "";
  };
  const revert = button("Revert", {
    onClick() {
      editor.revert();
      // The button disables itself, so focus moves on. Stacked, the list is hidden while a form
      // shows: the form's heading is the visible anchor then.
      if (editor.s.view === "detail" && !matchMedia(WIDE).matches) detail.focusHeading();
      else list.focusSelected();
    },
  });
  const close = button("Close", { onClick: () => closeOrAsk() });
  const save = button("Save", { className: "ce-primary", onClick: () => void doSave() });
  const actions = el("div", "ce-actions");
  actions.append(revert, close, save);
  const foot = el("footer", "ce-foot");
  foot.append(status, live, actions);

  // ---- the discard question ----
  // One question however often it is asked (Close, Esc, a quit): every caller shares its answer. It is
  // mounted inside the editor, so Ctrl+S is still taken here while it is up.
  /** @type {Promise<boolean> | null} */
  let asking = null;
  function askDiscard() {
    asking ??= confirmDialog({
      title: "Discard changes?",
      body: `Your unsaved changes to the ${mode.plural} will be lost.`,
      keepLabel: "Keep editing",
      confirmLabel: "Discard",
      host: dialog,
    }).then((discard) => {
      asking = null;
      if (discard) dialog.close();
      return discard;
    });
    return asking;
  }

  dialog.append(header, banner, blocked, body, foot);

  // ---- painting ----
  function paintBanner() {
    const { recovery } = editor.s;
    const unsupported = editor.unsupported();
    const parts = [];
    if (recovery) parts.push(el("p", "ce-banner-text", recovery));
    if (unsupported.length) {
      const shown = unsupported.slice(0, 5).join(", ") + (unsupported.length > 5 ? ", and more" : "");
      const text = el(
        "p",
        "ce-banner-text",
        `This file has ${plural(unsupported.length, "setting")} the editor has no field for (${shown}). They are kept, but the file cannot be saved until they are removed.`,
      );
      parts.push(text, button("Remove unsupported settings", { onClick: () => editor.dropUnsupported() }));
    }
    banner.replaceChildren(...parts);
    banner.hidden = parts.length === 0;
  }

  /** The footer's result line. Transient states ("Checking…") are shown but never announced. */
  function paintStatus() {
    const { validity, problems, saving, saveError, offline, justSaved } = editor.s;
    status.dataset.validity = saving ? "saving" : validity;
    /** @type {string | HTMLElement} */
    let shown = "";
    let say = "";
    if (saving) shown = say = "Saving…";
    else if (saveError) shown = say = saveError;
    else if (validity === "checking" || validity === "pending") shown = "Checking…";
    else if (validity === "offline") shown = say = offline;
    else if (validity === "invalid") {
      say = problems.count > 0 ? plural(problems.count, "problem") : "Not valid";
      const jump = button(say, { className: "ce-problems", onClick: showFirstProblem });
      jump.title = "Go to the first problem";
      shown = jump;
    } else {
      say = editor.dirty() ? "Ready to save" : justSaved ? "Saved" : "";
      shown = say || "No changes";
    }
    status.replaceChildren(shown);
    if (say) announce(say);
    else forgetAnnouncement();
  }

  function paintMeta() {
    const { status: phase, message, path, exists } = editor.s;
    const ready = phase === "ready";
    dirtyMark.hidden = !(ready && editor.dirty());
    pathLine.replaceChildren(path || (phase === "loading" ? "Loading…" : ""));
    if (ready && !exists) pathLine.append(el("span", "ce-newfile", "Will be created when you save"));
    body.hidden = !ready;
    foot.classList.toggle("ce-foot-blocked", phase === "blocked");
    blocked.hidden = phase !== "blocked";
    blocked.textContent = message;
    revert.hidden = save.hidden = phase === "blocked";
    revert.disabled = !(ready && editor.dirty());
    save.disabled = !editor.canSave();
    if (ready) paintStatus();
    else status.replaceChildren(phase === "loading" ? "Loading…" : "");
    paintBanner();
  }

  function showFirstProblem() {
    const target = editor.firstProblem();
    if (!target) return;
    editor.select(target, { showForm: true });
    const bad = detail.root.querySelector('[aria-invalid="true"], [data-invalid="true"]');
    if (bad instanceof HTMLElement) bad.focus();
    else detail.focusFirst();
  }

  editor.subscribe((topic) => {
    if (topic === "list") list.render();
    else if (topic === "detail") detail.render();
    else if (topic === "meta") {
      paintMeta();
      detail.paintProblems();
    } else if (topic === "view") body.dataset.view = editor.s.view;
    else sync.schedule();
  });

  // ---- saving and closing ----
  async function doSave() {
    if (await sync.save()) close.focus();
  }

  function closeOrAsk() {
    if (editor.s.saving) return;
    if (editor.s.status !== "ready" || !editor.dirty()) dialog.close();
    else void askDiscard();
  }

  exitGuard = {
    askToDiscard() {
      if (editor.s.status !== "ready" || !editor.dirty()) return null;
      return askDiscard();
    },
  };

  // Ctrl/Cmd+S saves. A key internal to this modal dialog (the ARIA dialog carve-out in
  // UX-CONVENTIONS.md), not an app shortcut: no terminal can be focused behind a modal, and
  // Ctrl+S must keep reaching terminals everywhere else.
  dialog.addEventListener("keydown", (event) => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== "s") return;
    event.preventDefault();
    if (!asking && editor.canSave()) void doSave();
  });

  dialog.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    if (!list.dismiss()) closeOrAsk();
  });
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (!list.dismiss()) closeOrAsk();
  });
  dialog.addEventListener("close", () => {
    // A quit or restart still waiting on the question must not hang: the editor is gone, so closing
    // the question keeps the app open (the same as "Keep editing"). After a Discard none is left.
    dialog.querySelector("dialog")?.close();
    cancelCapture();
    sync.dispose();
    dialog.remove();
    openDialog = null;
    exitGuard = null;
    if (returnFocus instanceof HTMLElement && returnFocus.isConnected) returnFocus.focus();
  });

  // ---- go ----
  document.body.append(dialog);
  openDialog = dialog;
  paintMeta();
  dialog.showModal();
  void sync.load().then(() => {
    if (editor.s.status === "ready") list.focusSelected();
    else close.focus();
  });
}
