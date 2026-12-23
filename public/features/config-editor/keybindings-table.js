// The Keyboard shortcuts section of the General form (`x-editor: "keybindings-table"`): one row per shortcut,
// by menu, with its keys in the document being edited. A key is recorded on the row (key-capture.js), kept
// in the document even when it may not be bound, and explained there; Save waits until it is fixed. Only
// this platform's keys are edited. The rows are painted from the document, never kept beside it.
import { el } from "../../core/dom.js";
import { state } from "../../core/state.js";
import { canReset, removeEntry, resetBinding, setBinding } from "../../lib/keybinding-edit.js";
import {
  bindingText,
  heldUntilRestart,
  isUnbound,
  PLATFORM_NAMES,
  rowProblems,
  shortcutGroups,
} from "../../lib/keybinding-rows.js";
import { platformKeys } from "../../lib/shortcuts.js";
import { plural } from "../../lib/values.js";
import { advanced, button, uid } from "./fields.js";
import { startCapture } from "./key-capture.js";
import { keybindingRow } from "./keybinding-row.js";

const RESTART = "Applies after restart";
const HOW_TO =
  "Choose a shortcut's keys, then press the new combination. Esc cancels, Backspace or Delete unbinds, Tab moves on.";

/** @typedef {import("../../lib/shortcuts.js").Shortcut} Shortcut */
/** @typedef {ReturnType<typeof import("./state.js").createEditorState>} Editor */

/** The entries no row can show (an unknown id, a block that is not an object), each with a button that removes it. */
function strayList(/** @type {(remove: { id: string } | "block") => void} */ onRemove) {
  const root = el("ul", "ce-key-strays");
  let painted = "";
  /** @param {string} message @param {string} text @param {{ id: string } | "block"} what */
  const stray = (message, text, what) => {
    const item = el("li", "ce-key-stray");
    const error = el("p", "ce-error", message);
    error.id = uid("ce-key-stray");
    const remove = button(text, { onClick: () => onRemove(what) });
    remove.dataset.invalid = "true";
    remove.setAttribute("aria-describedby", error.id);
    item.append(error, remove);
    return item;
  };
  return {
    root,
    /** Redrawn only when it changes, so a check that comes back does not take focus from a button. @param {ReturnType<typeof rowProblems>} problems */
    paint({ orphans, block }) {
      const next = JSON.stringify([orphans, block]);
      if (next === painted) return;
      painted = next;
      root.replaceChildren(
        ...(block === null ? [] : [stray(block, "Remove invalid keybindings block", "block")]),
        ...orphans.map(({ id, message }) => stray(message, `Remove ${id}`, { id })),
      );
    },
  };
}

/**
 * @param {Editor} editor
 * @returns {{ root: HTMLElement, control: HTMLElement, setErrors: (messages: string[]) => void }}
 */
export function keybindingsTable(editor) {
  const platform = platformKeys(navigator.platform);
  const draft = () => editor.s.doc.keybindings;
  const live = el("p", "sr-only");
  live.setAttribute("role", "status");

  /** @param {Shortcut} shortcut @param {Map<string, string>} held */
  const noteFor = ({ id, scope }, held) => {
    if (scope === "main") return window.CockpitDesktop ? RESTART : `Works in the desktop app only. ${RESTART}.`;
    const holder = held.get(id);
    return holder ? `No key until restart: ${holder} has it until then` : "";
  };

  /** Says what a change came to. @param {Shortcut} shortcut @param {string} name */
  const announce = (shortcut, name) => {
    const problems = rowProblems(draft(), platform).rows.get(shortcut.id);
    const held =
      shortcut.scope === "app" ? noteFor(shortcut, heldUntilRestart(draft(), state.shortcuts, platform)) : "";
    live.textContent = problems
      ? `${name}: ${problems.join("; ")}. Save is blocked.`
      : `${name}: ${bindingText(draft(), shortcut, platform)}.${held && ` ${held}.`}`;
  };

  /** @param {Shortcut} shortcut */
  const makeRow = (shortcut) => {
    const { id } = shortcut;
    /** @param {Record<string, unknown>} block */
    const change = (block) => {
      editor.setKeybindings(block); // repaints the rows
      announce(shortcut, row.name);
    };
    const unbind = () => change(setBinding(draft(), id, platform, ""));
    const row = keybindingRow(shortcut, {
      onReset: () => change(resetBinding(draft(), id, platform)),
      onUnbind: unbind,
      onCapture(control) {
        startCapture(control, {
          platform,
          onEnd(outcome) {
            if (outcome.kind === "set") change(setBinding(draft(), id, platform, outcome.accelerator));
            else if (outcome.kind === "unbind") unbind();
            else {
              paint();
              live.textContent = "Capture cancelled.";
            }
          },
        });
        paint();
        live.textContent = `Press a key for ${row.name}. Escape cancels.`;
      },
    });
    return { shortcut, row };
  };

  const strays = strayList((what) => {
    editor.setKeybindings(what === "block" ? {} : removeEntry(draft(), what.id));
    const left = editor.s.problems.general.keybindings?.length ?? 0;
    live.textContent = `Removed ${what === "block" ? "the invalid keybindings block" : what.id}.${left ? ` ${plural(left, "problem")} left. Save is blocked.` : ""}`;
    (strays.root.querySelector("button") ?? summary).focus();
  });

  /** @type {ReturnType<typeof makeRow>[]} */
  const rows = [];
  const groups = shortcutGroups().map(({ menu, shortcuts }) => {
    const heading = el("h4", "ce-key-group", menu);
    heading.id = uid("ce-key-group");
    const made = shortcuts.map(makeRow);
    rows.push(...made);
    const list = el("ul", "ce-keys");
    list.append(...made.map(({ row }) => row.root));
    const group = el("section");
    group.setAttribute("aria-labelledby", heading.id);
    group.append(heading, list);
    return group;
  });

  const section = advanced({
    summary: "Keyboard shortcuts",
    open: editor.s.keybindingsOpen,
    onToggle: (open) => {
      editor.s.keybindingsOpen = open;
    },
    children: [
      el(
        "p",
        "ce-hint",
        `${HOW_TO} These are the ${PLATFORM_NAMES[platform]} keys. Shortcuts marked “${RESTART}” apply after a restart.`,
      ),
      strays.root,
      ...groups,
    ],
  });
  section.classList.add("ce-keybindings-section");
  const summary = /** @type {HTMLElement} */ (section.querySelector("summary"));
  const count = el("span", "ce-advanced-meta");
  summary.append(count);
  const root = el("div", "ce-keybindings");
  root.append(section, live);

  function paint() {
    const block = draft();
    const problems = rowProblems(block, platform);
    const held = heldUntilRestart(block, state.shortcuts, platform);
    strays.paint(problems);
    for (const { shortcut, row } of rows) {
      row.paint({
        binding: bindingText(block, shortcut, platform),
        note: noteFor(shortcut, held),
        problems: problems.rows.get(shortcut.id) ?? [],
        canReset: canReset(block, shortcut.id, platform),
        canUnbind: !isUnbound(block, shortcut, platform),
      });
    }
  }

  return {
    root,
    control: summary,
    /** The messages are written for the file (`keybindings.<id>.<platform>: ...`): the rows word their own. */
    setErrors(messages) {
      count.textContent = messages.length ? plural(messages.length, "problem") : "";
      if (messages.length) section.open = true; // never hidden, as in Advanced
      paint();
    },
  };
}
