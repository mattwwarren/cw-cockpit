// Page-level event names shared across modules (and with the Electron main process), defined once.

/** A launcher config was saved; consumers read it as `MODES.launchers.savedEvent` (config-doc.js). */
export const CONFIG_SAVED_EVENT = "cockpit:config-saved";
/** A server-command config was saved; consumers read it as `MODES.servers.savedEvent`. */
export const SERVER_CONFIG_SAVED_EVENT = "cockpit:server-config-saved";
/** The native menu was clicked: main dispatches this on the window with the shortcut id as `detail`. */
export const DESKTOP_ACTION_EVENT = "cockpit:desktop-action";
