// The browser-input gate in front of a cockpit-hosted tmux pane. A wheel-up in the page enters
// tmux copy-mode (tmux.conf WheelUpPane), and a key typed while scrolled up would then go to
// copy-mode, not the shell. Before a typed chunk reaches the PTY, this gate asks tmux to leave
// copy-mode, so the key arrives at the live bottom. Mouse reports, focus events and terminal
// replies are not keys and never cancel.

import { execFile } from "node:child_process";
import { SESSION_RE, SOCKET_RE, tmuxClientEnv } from "./launcher.mjs";

/** @typedef {import("ws").RawData} RawData */
/** @typedef {{ socket: string, session: string }} TmuxScroll */
/**
 * "cancelled": the pane was in a mode and is out of it now. "not-in-mode": tmux refused, which is
 * expected when nothing scrolled. "failed": spawn error, timeout or an invalid name.
 * @typedef {"cancelled" | "not-in-mode" | "failed"} CancelOutcome
 */
/**
 * @typedef {object} PtyInputOptions
 * @property {TmuxScroll | null} scroll  the tmux session to guard, or null for a non-tmux pane
 * @property {(data: string | Buffer) => void} write  delivers bytes to the PTY
 * @property {(rows: number, cols: number) => void} [resize]
 * @property {(scroll: TmuxScroll) => Promise<CancelOutcome>} [cancel]
 * @property {() => number} [now]
 * @property {(ms: number) => Promise<void>} [sleep]
 */

/** Time after a wheel-up during which a "not in mode" cancel is retried (the wheel bytes may still be in flight). */
const WHEEL_RACE_MS = 150;
const WHEEL_RETRIES = 2;
const WHEEL_RETRY_GAP_MS = 30;
const CANCEL_TIMEOUT_MS = 1000;

// The control characters are built at run time: a regex literal carrying one fails the lint gate.
const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const CSI = `${ESC}\\[`;

// Sequences the page sends that are not keystrokes. Order does not matter: each is removed whole.
const NON_KEY = [
  new RegExp(`${CSI}<\\d+;\\d+;\\d+[Mm]`, "g"), // SGR mouse report (wheel is read separately)
  new RegExp(`${CSI}[IO]`, "g"), // focus in / out
  new RegExp(`${CSI}\\?[\\d;]*c`, "g"), // DA1 reply
  new RegExp(`${CSI}>[\\d;]*c`, "g"), // DA2 reply
  new RegExp(`${CSI}(?!1;[2-8]R)\\d+;\\d+R`, "g"), // cursor-position reply (a modified F3 is a key)
  new RegExp(`${CSI}\\?[\\d;]*\\$y`, "g"), // DECRPM reply
  new RegExp(`${CSI}\\?[\\d;]*[un]`, "g"), // unrecognised private CSI: default not typed
  new RegExp(`${CSI}[\\d;]*t`, "g"), // window report: default not typed
  new RegExp(`${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)`, "g"), // OSC reply
  new RegExp(`${ESC}P[^${ESC}]*${ESC}\\\\`, "g"), // DCS reply
];
const SGR_MOUSE = new RegExp(`${CSI}<(\\d+);\\d+;\\d+[Mm]`, "g");

/**
 * Splits one chunk of page input into what it does. `wheelUp` is set by an SGR wheel-up report;
 * `typed` is set when anything besides those non-key sequences remains.
 * @param {string} text
 * @returns {{ wheelUp: boolean, typed: boolean }}
 */
export function classifyInput(text) {
  let wheelUp = false;
  let rest = text.replace(SGR_MOUSE, (_match, button) => {
    if ((Number(button) & 67) === 64) wheelUp = true;
    return "";
  });
  for (const re of NON_KEY) rest = rest.replace(re, "");
  return { wheelUp, typed: rest.length > 0 };
}

/**
 * The default runner: one tmux client. Resolves its stdout; rejects with the exit status.
 * @param {string[]} args
 * @param {{ env: NodeJS.ProcessEnv, timeout: number }} opts
 * @returns {Promise<string>}
 */
function execTmux(args, opts) {
  return new Promise((resolve, reject) => {
    execFile("tmux", args, opts, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

// tmux 3.3a can stack modes (copy-mode over a base view-mode), and one cancel peels one layer.
// 3.4 and 3.8 clear in one; the cap only bounds the 3.3a case.
const MAX_MODE_LAYERS = 3;

/**
 * @param {unknown} err
 * @returns {unknown}
 */
function exitCodeOf(err) {
  return typeof err === "object" && err !== null ? /** @type {{ code?: unknown }} */ (err).code : undefined;
}

/**
 * Leaves copy-mode on the session's active pane, one client call per mode layer: `cancel`, then
 * `display-message` prints whether the pane is still in a mode (tmux runs the second command only
 * if the first succeeded). Fails open: a timeout, spawn error or invalid name resolves "failed",
 * and the caller still delivers the key.
 * @param {{ socket: string, session: string, run?: typeof execTmux, timeoutMs?: number }} opts
 * @returns {Promise<CancelOutcome>}
 */
export async function tmuxCancelScroll({ socket, session, run = execTmux, timeoutMs = CANCEL_TIMEOUT_MS }) {
  if (!SOCKET_RE.test(socket) || !SESSION_RE.test(session)) return "failed";
  const target = `=${session}:`;
  const args = [
    "-u",
    "-L",
    socket,
    "send-keys",
    "-X",
    "-t",
    target,
    "cancel",
    ";",
    "display-message",
    "-p",
    "-t",
    target,
    "#{pane_in_mode}",
  ];
  const env = tmuxClientEnv(process.env);
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve("failed"), timeoutMs);
    timer.unref();
  });
  const layers = (async () => {
    for (let layer = 0; layer < MAX_MODE_LAYERS; layer += 1) {
      let stdout;
      try {
        stdout = String((await run(args, { env, timeout: timeoutMs })) ?? "");
      } catch (err) {
        if (typeof exitCodeOf(err) !== "number") return /** @type {CancelOutcome} */ ("failed");
        // "not in a mode" on the first layer; on a later one it means the stack is already clear.
        return layer === 0 ? "not-in-mode" : "cancelled";
      }
      if (stdout.trim() !== "1") return "cancelled";
    }
    return "cancelled";
  })();
  try {
    return await Promise.race([layers, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Copy-mode state shared by every connection to one tmux session (a phone and a desktop can be
 * attached at once). `refs` counts the open connections; the entry is dropped with the last one.
 * @typedef {{ maybeScrolled: boolean, lastWheelAt: number, refs: number, chain: Promise<void> }} SessionScroll
 */
/** @type {Map<string, SessionScroll>} */
const sessionScroll = new Map();

/**
 * @param {TmuxScroll} scroll
 * @returns {{ key: string, state: SessionScroll }}
 */
function acquireScroll(scroll) {
  const key = `${scroll.socket}\0${scroll.session}`;
  // A fresh attach may find the pane in copy-mode (a reload while scrolled), so start by assuming so.
  const state = sessionScroll.get(key) ?? {
    maybeScrolled: true,
    lastWheelAt: Number.NEGATIVE_INFINITY,
    refs: 0,
    chain: Promise.resolve(),
  };
  state.refs += 1;
  sessionScroll.set(key, state);
  return { key, state };
}

/**
 * The input gate for one WebSocket connection. Every message runs through one promise chain, so
 * a key queued behind a pending cancel cannot overtake it. Each step is fail-open: a failed cancel
 * still writes the bytes.
 * @param {PtyInputOptions} opts
 * @returns {{ onMessage: (raw: RawData, isBinary: boolean) => Promise<void>, dispose: () => void }}
 */
export function createPtyInput({
  scroll,
  write,
  resize = () => {},
  cancel = (s) => tmuxCancelScroll(s),
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}) {
  const shared = scroll ? acquireScroll(scroll) : null;
  let disposed = false;
  let chain = Promise.resolve();

  /**
   * Leaves copy-mode. Classification, flag set and flag clear all happen in chain order, so a wheel
   * queued behind a pending cancel sets the flag after the cancel clears it.
   * @param {TmuxScroll} target
   * @param {SessionScroll} state
   */
  async function leaveScroll(target, state) {
    state.maybeScrolled = false;
    let outcome = await cancel(target);
    let retries = 0;
    while (outcome === "not-in-mode" && retries < WHEEL_RETRIES && now() - state.lastWheelAt < WHEEL_RACE_MS) {
      retries += 1;
      await sleep(WHEEL_RETRY_GAP_MS);
      outcome = await cancel(target);
    }
  }

  /**
   * @param {string | Buffer} data
   * @param {string} text  the same bytes as text, for classification
   */
  async function deliverPart(data, text) {
    if (scroll !== null && shared !== null) {
      const { typed } = classifyInput(text);
      if (typed && shared.state.maybeScrolled) {
        try {
          await leaveScroll(scroll, shared.state);
        } catch {
          // Fail open: the key is still delivered below.
        }
      }
    }
    if (!disposed) write(data);
  }

  /**
   * Delivers a frame in byte order. A wheel report must reach tmux before a following key can
   * trigger cancellation; otherwise the wheel would enter copy-mode after the cancel and swallow
   * that key.
   * @param {string | Buffer} data
   * @param {string} text
   */
  async function deliver(data, text) {
    if (scroll === null || shared === null) {
      if (!disposed) write(data);
      return;
    }
    const wheelReports = [];
    SGR_MOUSE.lastIndex = 0;
    let match;
    for (;;) {
      match = SGR_MOUSE.exec(text);
      if (match === null) break;
      wheelReports.push({ index: match.index, text: match[0], button: match[1] });
    }
    let offset = 0;
    for (const report of wheelReports) {
      if (report.index > offset) {
        const part = typeof data === "string" ? data.slice(offset, report.index) : data.subarray(offset, report.index);
        await deliverPart(part, text.slice(offset, report.index));
      }
      const end = report.index + report.text.length;
      const mouse = typeof data === "string" ? data.slice(report.index, end) : data.subarray(report.index, end);
      if (!disposed) write(mouse);
      if ((Number(report.button) & 67) === 64) {
        shared.state.maybeScrolled = true;
        shared.state.lastWheelAt = now();
      }
      offset = end;
    }
    if (offset < text.length) {
      const part = typeof data === "string" ? data.slice(offset) : data.subarray(offset);
      await deliverPart(part, text.slice(offset));
    }
  }

  /**
   * @param {Buffer} buf
   * @param {boolean} isBinary
   */
  async function handle(buf, isBinary) {
    if (disposed) return;
    if (isBinary) {
      await deliver(buf, buf.toString("latin1"));
      return;
    }
    /** @type {unknown} */
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (typeof msg !== "object" || msg === null) return;
    const { type, data, rows, cols } = /** @type {Record<string, unknown>} */ (msg);
    if (type === "input" && typeof data === "string") {
      await deliver(data, data);
    } else if (type === "resize" && typeof rows === "number" && typeof cols === "number") {
      if (Number.isInteger(rows) && Number.isInteger(cols)) resize(rows, cols);
    }
  }

  /**
   * @param {RawData} raw
   * @param {boolean} isBinary
   * @returns {Promise<void>}
   */
  function onMessage(raw, isBinary) {
    const buf = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
    if (shared !== null) {
      shared.state.chain = shared.state.chain.then(() => handle(buf, isBinary)).catch(() => {});
      return shared.state.chain;
    }
    chain = chain.then(() => handle(buf, isBinary)).catch(() => {});
    return chain;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (scroll === null || shared === null) return;
    shared.state.refs -= 1;
    if (shared.state.refs <= 0) sessionScroll.delete(shared.key);
  }

  return { onMessage, dispose };
}
