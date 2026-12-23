// The config editor's conversation with the server: read the file, ask whether what is on screen is
// valid (a moment after the last edit), and save it. The server (config-editor.mjs) is the only
// validator; a stale answer, one for text that has since changed, is dropped.
import { getJson, postJson } from "../../core/api.js";
import { hydrate } from "../../lib/config-doc.js";
import { hintsFrom } from "../../lib/config-hints.js";
import { envProblems } from "../../lib/config-problems.js";
import { BINDINGS_LOADED_EVENT } from "../../lib/events.js";
import { isObject } from "../../lib/values.js";

const VALIDATE_DELAY_MS = 400;
const MAX_BYTES_NOTE = "This file is larger than the editor can read, so it starts from the defaults.";

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @param {ReturnType<typeof import("./state.js").createEditorState>} editor */
export function createSync(editor) {
  const { mode, modeName } = editor.s;
  let timer = 0;
  let round = 0; // bumped by every edit and by close: answers from older rounds are ignored
  let closed = false;
  /** @type {unknown} the `lan` value on disk as last seen: the server refuses a change based on an older one */
  let lanBase = null;

  /** What the server returned for the file, as a document and a note on anything that did not fit. */
  function read(/** @type {Record<string, any>} */ state) {
    if (state.tooLarge) return { raw: null, recovery: MAX_BYTES_NOTE };
    try {
      const raw = JSON.parse(state.text ?? "{}");
      if (!isObject(raw))
        return { raw: null, recovery: "The top level of this file is not an object, so it starts from the defaults." };
      return { raw, recovery: "" };
    } catch (error) {
      return {
        raw: null,
        recovery: `This file is not valid JSON (${messageOf(error)}), so it starts from the defaults.`,
      };
    }
  }

  async function load() {
    try {
      const state = await getJson(mode.endpoint);
      if (closed) return;
      // Reopening the editor is how a hand edit of keybindings takes effect. Only the launcher config has them.
      if (state.effectiveBindings)
        window.dispatchEvent(new CustomEvent(BINDINGS_LOADED_EVENT, { detail: state.effectiveBindings }));
      const { raw, recovery: unreadable } = read(state);
      lanBase = raw?.lan ?? null;
      let source = raw;
      if (source === null) {
        try {
          source = JSON.parse(state.defaultText ?? "{}");
        } catch {
          source = {};
        }
      }
      const { doc, notes } = hydrate(source, modeName, state.schema);
      const shaped = notes.length
        ? `Some values did not have the expected shape and were replaced by defaults: ${notes.slice(0, 5).join(", ")}${notes.length > 5 ? ", and more" : ""}. Review them before saving.`
        : "";
      editor.load(doc, {
        path: state.path ?? "",
        exists: !!state.exists,
        recovery: unreadable || shaped,
        hints: hintsFrom(state.schema, mode.collection),
        schema: state.schema,
        overrides: isObject(state.overrides) ? state.overrides : {},
        effectiveBindings: state.effectiveBindings, // only the launcher config has them
        lanInterfaces: state.lanInterfaces, // nor has any other the LAN settings
        lanManage: state.lanManage,
      });
      schedule(true); // validate what was just read without the editing pause
    } catch (error) {
      if (!closed) editor.block(`Could not load the configuration: ${messageOf(error)}`);
    }
  }

  async function validateNow() {
    const mine = ++round;
    const { doc } = editor.s;
    if (doc.items.some((item) => envProblems(item.env).length > 0)) {
      editor.setLocalVerdict();
      return;
    }
    editor.setValidity("checking");
    try {
      const result = await postJson(`${mode.endpoint}/validate`, { text: editor.text() });
      if (closed || mine !== round) return;
      editor.setVerdict(Array.isArray(result.problems) ? result.problems : [], !!result.ok);
    } catch (error) {
      if (closed || mine !== round) return;
      editor.setValidity("offline", `Could not check the configuration: ${messageOf(error)}`);
    }
  }

  /** Waits for a pause in editing, then validates. Call after every change to the document. */
  function schedule(immediately = false) {
    round++;
    clearTimeout(timer);
    timer = window.setTimeout(() => void validateNow(), immediately ? 0 : VALIDATE_DELAY_MS);
  }

  async function save() {
    if (!editor.canSave()) return false;
    clearTimeout(timer);
    round++;
    editor.setSaving(true);
    // What is sent is what gets marked saved; the operator may keep typing while the request runs.
    const sentText = editor.text();
    const sentDoc = structuredClone(editor.s.doc);
    try {
      await postJson(mode.endpoint, modeName === "launchers" ? { text: sentText, lanBase } : { text: sentText });
      lanBase = JSON.parse(sentText).lan ?? null;
      if (!closed) editor.markSaved(sentText, sentDoc);
      window.dispatchEvent(new CustomEvent(mode.savedEvent));
      return true;
    } catch (error) {
      if (closed) return false;
      editor.setSaving(false, `Not saved: ${messageOf(error)}`);
      schedule(true); // the server's own list of problems says what to fix
      return false;
    }
  }

  return {
    load,
    schedule,
    save,
    /** Stops timers and ignores anything still in flight. */
    dispose() {
      closed = true;
      round++;
      clearTimeout(timer);
    },
  };
}
