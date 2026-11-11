// The browser-input gate in front of a cockpit tmux pane (pty-input.mjs): what counts as a typed
// key, when the gate leaves copy-mode, and the ordering and failure rules around it.

import assert from "node:assert/strict";
import { test } from "node:test";
import { tmuxClientEnv } from "../launcher.mjs";
import { createPtyInput, tmuxCancelScroll } from "../pty-input.mjs";

const WHEEL_UP = "\x1b[<64;10;5M";
const CLICK = "\x1b[<0;10;5M";

/** @param {unknown} msg */
const json = (msg) => Buffer.from(JSON.stringify(msg));
/** @param {string} data */
const input = (data) => json({ type: "input", data });

/** A promise the test resolves by hand. */
function deferred() {
  /** @type {() => void} */
  let release = () => {};
  const promise = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  return { promise, release };
}

let sessionCounter = 0;

/**
 * One gated connection to a fake tmux session. `outcomes` are returned by successive cancels
 * (default "cancelled"); the log records cancels, writes and resizes in the order they happened.
 * @param {{ tmux?: boolean, outcomes?: string[], clock?: { now: number }, cancelImpl?: () => Promise<string> }} [opts]
 */
function fixture({ tmux = true, outcomes = [], clock = { now: 1000 }, cancelImpl } = {}) {
  const log = /** @type {string[]} */ ([]);
  const sleeps = /** @type {number[]} */ ([]);
  const queue = [...outcomes];
  const scroll = tmux ? { socket: "cw-cockpit", session: `cockpit-t${++sessionCounter}` } : null;
  const input = createPtyInput({
    scroll,
    write: (data) => log.push(`write:${typeof data === "string" ? data : data.toString("latin1")}`),
    resize: (rows, cols) => log.push(`resize:${rows}x${cols}`),
    cancel: async () => {
      log.push("cancel");
      if (cancelImpl) return /** @type {any} */ (await cancelImpl());
      return /** @type {any} */ (queue.shift() ?? "cancelled");
    },
    now: () => clock.now,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { input, log, sleeps, clock, scroll };
}

test("the first typed input after attach cancels copy-mode once, then writes", async () => {
  const { input: gate, log } = fixture();
  await gate.onMessage(input("a"), false);
  await gate.onMessage(input("b"), false);
  assert.deepEqual(log, ["cancel", "write:a", "write:b"]);
});

test("mouse, focus and replies are written but never cancel", async () => {
  const { input: gate, log } = fixture();
  await gate.onMessage(input(CLICK), false);
  await gate.onMessage(input("\x1b[I"), false);
  await gate.onMessage(input("\x1b[?62;4c"), false);
  assert.deepEqual(log, [`write:${CLICK}`, "write:\x1b[I", "write:\x1b[?62;4c"]);
});

test("after a wheel-up, the next key cancels then writes", async () => {
  const { input: gate, log } = fixture();
  await gate.onMessage(input("x"), false); // clears the attach flag
  await gate.onMessage(input(WHEEL_UP), false);
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, ["cancel", "write:x", `write:${WHEEL_UP}`, "cancel", "write:a"]);
});

test("a binary wheel-up frame sets the flag too", async () => {
  const { input: gate, log } = fixture();
  await gate.onMessage(input("x"), false);
  await gate.onMessage(Buffer.from(WHEEL_UP, "latin1"), true);
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, ["cancel", "write:x", `write:${WHEEL_UP}`, "cancel", "write:a"]);
});

test("two inputs queued while a cancel is pending are written in order", async () => {
  const gate = deferred();
  const { input: pty, log } = fixture({
    cancelImpl: async () => {
      await gate.promise;
      return "cancelled";
    },
  });
  const first = pty.onMessage(input("a"), false);
  const second = pty.onMessage(input("b"), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["cancel"], "nothing written while the cancel is pending");
  gate.release();
  await Promise.all([first, second]);
  assert.deepEqual(log, ["cancel", "write:a", "write:b"]);
});

test("two connections share the pending cancel queue", async () => {
  const gate = deferred();
  const log = /** @type {string[]} */ ([]);
  const scroll = { socket: "cw-cockpit", session: `cockpit-shared${++sessionCounter}` };
  const cancel = async () => {
    log.push("cancel");
    await gate.promise;
    log.push("cancel-done");
    return /** @type {const} */ ("cancelled");
  };
  const write = (/** @type {string | Buffer} */ data) => log.push(`write:${String(data)}`);
  const a = createPtyInput({ scroll, write, cancel, now: () => 0 });
  const b = createPtyInput({ scroll, write, cancel, now: () => 0 });
  const first = a.onMessage(input("a"), false);
  const second = b.onMessage(input("b"), false);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(log, ["cancel"], "both writes wait for the shared cancel");
  gate.release();
  await Promise.all([first, second]);
  assert.deepEqual(log, ["cancel", "cancel-done", "write:a", "write:b"]);
  a.dispose();
  b.dispose();
});

test("a wheel queued behind a pending cancel sets the flag after the cancel clears it", async () => {
  const gate = deferred();
  const { input: pty, log } = fixture({
    cancelImpl: async () => {
      await gate.promise;
      return "cancelled";
    },
  });
  const p1 = pty.onMessage(input("a"), false);
  const p2 = pty.onMessage(input(WHEEL_UP), false);
  const p3 = pty.onMessage(input("b"), false);
  await new Promise((resolve) => setImmediate(resolve));
  gate.release();
  await Promise.all([p1, p2, p3]);
  assert.deepEqual(log, ["cancel", "write:a", `write:${WHEEL_UP}`, "cancel", "write:b"]);
});

test("a wheel followed by a key in one frame writes the wheel before cancelling for the key", async () => {
  const { input: gate, log } = fixture();
  await gate.onMessage(input("x"), false);
  await gate.onMessage(input(`${WHEEL_UP}a`), false);
  assert.deepEqual(log, ["cancel", "write:x", `write:${WHEEL_UP}`, "cancel", "write:a"]);
});

test("cancel reporting not-in-mode clears the flag", async () => {
  const { input: gate, log } = fixture({ outcomes: ["not-in-mode"] });
  await gate.onMessage(input("a"), false);
  await gate.onMessage(input("b"), false);
  assert.deepEqual(log, ["cancel", "write:a", "write:b"]);
});

test("a recent wheel and a not-in-mode cancel retries and succeeds", async () => {
  const { input: gate, log, sleeps, clock } = fixture({ outcomes: ["not-in-mode", "cancelled"] });
  clock.now = 1000;
  await gate.onMessage(input(WHEEL_UP), false); // lastWheelAt = 1000
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, [`write:${WHEEL_UP}`, "cancel", "cancel", "write:a"]);
  assert.deepEqual(sleeps, [30]);
});

test("the wheel retry is capped at two retries", async () => {
  const { input: gate, log, sleeps, clock } = fixture({ outcomes: ["not-in-mode", "not-in-mode", "not-in-mode"] });
  clock.now = 1000;
  await gate.onMessage(input(WHEEL_UP), false);
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, [`write:${WHEEL_UP}`, "cancel", "cancel", "cancel", "write:a"]);
  assert.deepEqual(sleeps, [30, 30]);
});

test("a wheel older than the race window does not retry", async () => {
  const { input: gate, log, sleeps, clock } = fixture({ outcomes: ["not-in-mode"] });
  clock.now = 1000;
  await gate.onMessage(input(WHEEL_UP), false);
  clock.now = 1200;
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, [`write:${WHEEL_UP}`, "cancel", "write:a"]);
  assert.deepEqual(sleeps, []);
});

test("a throwing cancel still lets the key through, and later keys are unaffected", async () => {
  const { input: gate, log } = fixture({
    cancelImpl: async () => {
      throw new Error("boom");
    },
  });
  await gate.onMessage(input("a"), false);
  await gate.onMessage(input("b"), false);
  assert.deepEqual(log, ["cancel", "write:a", "write:b"]);
});

test("a never-resolving tmux cancel times out, fails open, and the key is written", async () => {
  const { input: pty, log } = fixture({
    cancelImpl: () =>
      tmuxCancelScroll({
        socket: "cw-cockpit",
        session: "cockpit-hung",
        run: () => new Promise(() => {}),
        timeoutMs: 5,
      }),
  });
  await pty.onMessage(input("a"), false);
  assert.deepEqual(log, ["cancel", "write:a"]);
});

test("after dispose nothing is written, even for messages already queued", async () => {
  const gate = deferred();
  const { input: pty, log } = fixture({
    cancelImpl: async () => {
      await gate.promise;
      return "cancelled";
    },
  });
  const pending = pty.onMessage(input("a"), false);
  pty.dispose();
  gate.release();
  await pending;
  await pty.onMessage(input("b"), false);
  assert.deepEqual(log, [], "a step queued before dispose never runs: no cancel, no write");
});

test("a non-tmux kind writes straight through and never cancels", async () => {
  const { input: gate, log } = fixture({ tmux: false });
  await gate.onMessage(input(WHEEL_UP), false);
  await gate.onMessage(input("a"), false);
  assert.deepEqual(log, [`write:${WHEEL_UP}`, "write:a"]);
});

test("connections to one session share the flag: a wheel on one makes the other cancel", async () => {
  const scroll = { socket: "cw-cockpit", session: `cockpit-shared${++sessionCounter}` };
  const log = /** @type {string[]} */ ([]);
  const cancel = async () => {
    log.push("cancel");
    return /** @type {const} */ ("cancelled");
  };
  const write = (/** @type {string | Buffer} */ data) => log.push(`write:${String(data)}`);
  const a = createPtyInput({ scroll, write, cancel, now: () => 0 });
  const b = createPtyInput({ scroll, write, cancel, now: () => 0 });
  await a.onMessage(input("x"), false); // clears the attach flag via connection a
  await a.onMessage(input(WHEEL_UP), false);
  await b.onMessage(input("a"), false);
  assert.deepEqual(log, ["cancel", "write:x", `write:${WHEEL_UP}`, "cancel", "write:a"]);
  a.dispose();
  b.dispose();
});

test("resize messages with integers reach resize; bad JSON, non-integers and null are ignored", async () => {
  const { input: gate, log } = fixture({ tmux: false });
  await gate.onMessage(json({ type: "resize", rows: 30, cols: 100 }), false);
  await gate.onMessage(json({ type: "resize", rows: 30.5, cols: 100 }), false);
  await gate.onMessage(json({ type: "resize", rows: "30", cols: 100 }), false);
  await gate.onMessage(Buffer.from("{not json"), false);
  await gate.onMessage(Buffer.from("null"), false);
  assert.deepEqual(log, ["resize:30x100"]);
});

test("a binary frame is written as the same bytes", async () => {
  const { input: gate, log } = fixture({ tmux: false });
  await gate.onMessage(Buffer.from("ls\n"), true);
  assert.deepEqual(log, ["write:ls\n"]);
});

const CHAIN = [
  "-u",
  "-L",
  "cw-cockpit",
  "send-keys",
  "-X",
  "-t",
  "=cockpit-x:",
  "cancel",
  ";",
  "display-message",
  "-p",
  "-t",
  "=cockpit-x:",
  "#{pane_in_mode}",
];

test("tmuxCancelScroll: exact argv and client env; a pane left out of a mode is cancelled", async () => {
  /** @type {{ args: string[], env: NodeJS.ProcessEnv, timeout: number }[]} */
  const seen = [];
  const outcome = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async (args, opts) => {
      seen.push({ args, env: opts.env, timeout: opts.timeout });
      return "0\n";
    },
  });
  assert.equal(outcome, "cancelled");
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0]?.args, CHAIN);
  assert.deepEqual(seen[0]?.env, tmuxClientEnv(process.env));
});

test("tmuxCancelScroll: a stacked mode (tmux 3.3a) takes a second layer, then is cancelled", async () => {
  const replies = ["1\n", "0\n"];
  let calls = 0;
  const outcome = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async () => {
      calls += 1;
      return replies.shift() ?? "0\n";
    },
  });
  assert.equal(outcome, "cancelled");
  assert.equal(calls, 2);
});

test("tmuxCancelScroll: the layer loop is capped; a pane still stacked after the cap is cancelled", async () => {
  let calls = 0;
  const outcome = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async () => {
      calls += 1;
      return "1\n";
    },
  });
  assert.equal(outcome, "cancelled");
  assert.equal(calls, 3);
});

test("tmuxCancelScroll: a later layer answered 'not in a mode' means the stack is clear", async () => {
  let calls = 0;
  const outcome = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async () => {
      calls += 1;
      if (calls === 1) return "1\n";
      throw Object.assign(new Error("not in a mode"), { code: 1 });
    },
  });
  assert.equal(outcome, "cancelled");
  assert.equal(calls, 2);
});

test("tmuxCancelScroll: exit status on the first layer is not-in-mode, any other error is failed", async () => {
  const exited = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async () => {
      throw Object.assign(new Error("not in a mode"), { code: 1 });
    },
  });
  assert.equal(exited, "not-in-mode");
  const other = await tmuxCancelScroll({
    socket: "cw-cockpit",
    session: "cockpit-x",
    run: async () => {
      throw new Error("spawn tmux ENOENT");
    },
  });
  assert.equal(other, "failed");
});

test("tmuxCancelScroll: an invalid socket or session fails without running tmux", async () => {
  let ran = false;
  const run = async () => {
    ran = true;
    return "";
  };
  assert.equal(await tmuxCancelScroll({ socket: "Bad Socket", session: "cockpit-x", run }), "failed");
  assert.equal(await tmuxCancelScroll({ socket: "cw-cockpit", session: "not-a-cockpit-name", run }), "failed");
  assert.equal(ran, false);
});
