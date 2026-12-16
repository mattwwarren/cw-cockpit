// Names that several modules (and the server) must agree on, defined once.
//
// A pane is backed by either a tmux session or a Claude background agent. A tmux session has a
// purpose: a plain terminal, or a configured server command (shown in the Servers drawer, not in the
// work tabs). launcher.mjs writes the purpose into the session; the page reads it back.

export const KIND_TMUX = "tmux";
export const KIND_CLAUDE = "claude";
/** A read-only view of a previewed workspace file. It has no session behind it: it is restored by path. */
export const KIND_PREVIEW = "preview";
/** A scratch note: a markdown editor over one file in the notes folder, restored by file name. */
export const KIND_NOTE = "note";
export const KIND_BOARD = "board";
export const BOARD_ID = "main";

// Wire values shared by cw projection, HTTP validation and board rules.
export const STAGES = Object.freeze(/** @type {const} */ (["harden", "plan", "impl", "review", "finalize"]));
export const RECOMMEND = Object.freeze({ WAIT: "WAIT", PEEK: "PEEK", STOP: "STOP" });
export const RECOMMENDS = Object.freeze(Object.values(RECOMMEND));
export const ATTENTION = Object.freeze({ BLOCKED: "blocked", NEEDS_YOU: "needs_you", FINE: "fine" });
export const ROSTER_STATE = Object.freeze({
  EMPTY: "empty",
  PROVISIONAL: "provisional",
  RETAINED: "retained",
  PAIRED: "paired",
});
export const COMPLETED = "completed";
export const TERMINAL_STATUSES = Object.freeze([COMPLETED, "failed", "cancelled"]);
// Producer binding IDs are allocated in this order.
export const BOARD_ROLES = Object.freeze(/** @type {const} */ (["worker", "parent"]));

export const POLL_STATUS = Object.freeze({ UNSETTLED: "unsettled", SUCCESS: "success", FAILURE: "failure" });
/** @type {{status: (typeof POLL_STATUS)[keyof typeof POLL_STATUS], requestOrdinal: number | null, error: string | null}} */
export const UNSETTLED_POLL = Object.freeze({ status: POLL_STATUS.UNSETTLED, requestOrdinal: null, error: null });

/** @param {{recommend: string}} ticket */
export const ticketAttention = ({ recommend }) =>
  recommend === RECOMMEND.PEEK || recommend === RECOMMEND.STOP ? ATTENTION.NEEDS_YOU : ATTENTION.FINE;

/** Preview API codes shared by the server handler and browser error text. */
export const PREVIEW_CODES = Object.freeze({
  BAD_PATH: "bad_path",
  UNSUPPORTED: "unsupported",
  NOT_FOUND: "not_found",
  OUTSIDE_ROOT: "outside_root",
  TOO_LARGE: "too_large",
  LAN_DISABLED: "lan_disabled",
  METHOD_NOT_ALLOWED: "method_not_allowed",
  FAILED: "failed",
});

/** Every kind a saved layout may hold. @param {unknown} kind */
export const isPaneKind = (kind) =>
  [KIND_TMUX, KIND_CLAUDE, KIND_PREVIEW, KIND_NOTE, KIND_BOARD].includes(String(kind));

export const PURPOSE_SERVER = "server";
export const PURPOSE_TERMINAL = "terminal";

/** @param {{ purpose?: string } | null | undefined} term a row of /api/terminals */
export const isServerTerminal = (term) => term?.purpose === PURPOSE_SERVER;
