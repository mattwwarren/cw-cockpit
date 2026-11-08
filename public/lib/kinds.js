// Names that several modules (and the server) must agree on, defined once.
//
// A pane is backed by either a tmux session or a Claude background agent. A tmux session has a
// purpose: a plain terminal, or a configured server command (shown in the Servers drawer, not in the
// work tabs). launcher.mjs writes the purpose into the session; the page reads it back.

export const KIND_TMUX = "tmux";
export const KIND_CLAUDE = "claude";

export const PURPOSE_SERVER = "server";
export const PURPOSE_TERMINAL = "terminal";

/** @param {{ purpose?: string } | null | undefined} term a row of /api/terminals */
export const isServerTerminal = (term) => term?.purpose === PURPOSE_SERVER;
