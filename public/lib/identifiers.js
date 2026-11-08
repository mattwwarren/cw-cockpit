// The rules for names the config files use, defined once. The server (launcher.mjs) validates with
// them and the config editor derives and checks ids with them, so the two cannot disagree.

/** The longest launcher / server-command id. */
export const ID_MAX_LENGTH = 31;

/** A launcher or server-command id: lowercase letters, digits, "-" and "_", starting with a letter or digit. */
export const ID_RE = new RegExp(`^[a-z0-9][a-z0-9_-]{0,${ID_MAX_LENGTH - 1}}$`);

/** An environment variable name. */
export const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
