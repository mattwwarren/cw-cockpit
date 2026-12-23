// Page-level event names shared across modules (and with the Electron main process), defined once.

/** A launcher config was saved; consumers read it as `MODES.launchers.savedEvent` (config-doc.js). */
export const CONFIG_SAVED_EVENT = "cockpit:config-saved";
/** A server-command config was saved; consumers read it as `MODES.servers.savedEvent`. */
export const SERVER_CONFIG_SAVED_EVENT = "cockpit:server-config-saved";
/** The launcher editor read the config file: `detail` is its `effectiveBindings` (features/keyboard.js applies them). */
export const BINDINGS_LOADED_EVENT = "cockpit:bindings-loaded";
/** The native menu was clicked: main dispatches this on the window with the shortcut id as `detail`. */
export const DESKTOP_ACTION_EVENT = "cockpit:desktop-action";
/** A path was Ctrl-clicked in a terminal: `detail` is `{ path, source }` (the clicked pane). */
export const PREVIEW_OPEN_EVENT = "cockpit:preview-open";
/** The theme was applied or changed (features/theme.js); the root's `data-theme` holds the explicit choice. */
export const THEME_CHANGE_EVENT = "cockpit:theme-change";
/** An ended terminal's banner was pressed: `detail` is `{ pane }` (features/resume.js resumes it). */
export const RESUME_REQUEST_EVENT = "cockpit:resume-request";
/** A terminal poll succeeded and `state.terminals` / `state.ended` are fresh. */
export const TERMINALS_POLLED_EVENT = "cockpit:terminals-polled";
/** "New scratch note" was chosen (menu or shortcut): features/notes.js opens one. */
export const NOTE_NEW_EVENT = "cockpit:note-new";
export const SHOW_SQUAD_BOARD_EVENT = "cockpit:show-squad-board";
export const LAYOUT_RESTORED_EVENT = "cockpit:layout-restored";
/** The shared /api/cw poll settled; panes read committed state from the window state object. */
export const CW_BOARD_POLLED_EVENT = "cockpit:cw-board-polled";
export const AGENTS_POLLED_EVENT = "cockpit:agents-polled";
export const BOARD_SELECT_EVENT = "cockpit:board-select";
export const BOARD_SELECTION_CHANGED_EVENT = "cockpit:board-selection-changed";
export const BOARD_ACTION_EVENT = "cockpit:board-action";
export const BOARD_MANUAL_ACTION = Object.freeze({
  LINK: "link",
  CHANGE: "link-change",
  UNLINK: "unlink",
  OPEN: "manual-open",
});
export const WORK_TAB_ACTIVATED_EVENT = "cockpit:work-tab-activated";
export const WORK_TAB_DEACTIVATED_EVENT = "cockpit:work-tab-deactivated";
export const PANE_DISPOSED_EVENT = "cockpit:pane-disposed";
export const PANE_CONNECTION_EVENT = "cockpit:pane-connection";
export const BOARD_MANUAL_CHANGED_EVENT = "cockpit:board-manual-changed";
export const OPEN_FILE_EVENT = "cockpit:open-file";
