// exit-guard.mjs: leaving the app waits for the page's answer about unsaved work, never longer than a
// wedged page deserves. Fake ipcMain and window; mocked timers; no Electron.

import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { CLOSE_REPLY, CLOSE_REQUEST, createExitGuard, REPLY_TIMEOUT_MS } from "../exit-guard.mjs";

const ORIGIN = "http://127.0.0.1:4321";

function setup(overrides = {}) {
  /** @type {Record<string, (event: object, ...args: unknown[]) => void>} */
  const handlers = {};
  /** @type {unknown[][]} */
  const sent = [];
  const webContents = {
    id: "ours",
    loading: false,
    crashed: false,
    isLoading: () => webContents.loading,
    isCrashed: () => webContents.crashed,
    send: (/** @type {unknown[]} */ ...args) => sent.push(args),
  };
  const win = { destroyed: false, isDestroyed: () => win.destroyed, webContents, close: mock.fn() };
  const guard = createExitGuard({
    ipcMain: /** @type {never} */ ({
      on: (/** @type {string} */ channel, /** @type {(event: object, ...args: unknown[]) => void} */ fn) => {
        handlers[channel] = fn;
      },
    }),
    win: /** @type {never} */ (win),
    origin: ORIGIN,
    ...overrides,
  });
  const reply = (/** @type {unknown} */ id, /** @type {unknown} */ state, /** @type {object} */ event = {}) =>
    handlers[CLOSE_REPLY]?.({ sender: webContents, senderFrame: { url: `${ORIGIN}/` }, ...event }, id, state);
  return { guard, win, webContents, sent, reply };
}

test("a page with nothing unsaved lets the app leave at once", () => {
  const { guard, sent, reply } = setup();
  const proceed = mock.fn();
  guard.guarded(proceed);
  assert.deepEqual(sent, [[CLOSE_REQUEST, 1]]);
  assert.equal(proceed.mock.callCount(), 0, "nothing happens before the page answers");
  reply(1, "clear");
  assert.equal(proceed.mock.callCount(), 1);
});

test("Keep editing cancels; Discard leaves; an open question has no timeout", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { guard, reply } = setup();
    const kept = mock.fn();
    guard.guarded(kept);
    reply(1, "asking");
    mock.timers.tick(REPLY_TIMEOUT_MS * 10);
    assert.equal(kept.mock.callCount(), 0, "a person is deciding: no timeout");
    reply(1, "keep");
    assert.equal(kept.mock.callCount(), 0);

    const discarded = mock.fn();
    guard.guarded(discarded); // a new request after Keep editing works
    reply(2, "asking");
    reply(2, "discard");
    assert.equal(discarded.mock.callCount(), 1);
  } finally {
    mock.timers.reset();
  }
});

test("a page that never answers is left behind after the timeout (Ctrl+Q always quits)", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { guard } = setup();
    const proceed = mock.fn();
    guard.guarded(proceed);
    mock.timers.tick(REPLY_TIMEOUT_MS - 1);
    assert.equal(proceed.mock.callCount(), 0);
    mock.timers.tick(1);
    assert.equal(proceed.mock.callCount(), 1);
  } finally {
    mock.timers.reset();
  }
});

test("after a timeout the app is force-exited if the ordinary quit has not finished; an answered request is not", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const forceExit = mock.fn();
    const { guard } = setup({ forceExit, forceExitMs: 2000 });
    guard.guarded(mock.fn());
    mock.timers.tick(REPLY_TIMEOUT_MS);
    assert.equal(forceExit.mock.callCount(), 0);
    mock.timers.tick(2000);
    assert.equal(forceExit.mock.callCount(), 1);

    const answered = setup({ forceExit, forceExitMs: 2000 });
    answered.guard.guarded(mock.fn());
    answered.reply(1, "clear");
    mock.timers.tick(REPLY_TIMEOUT_MS + 5000);
    assert.equal(forceExit.mock.callCount(), 1, "a page that answered needs no force");
  } finally {
    mock.timers.reset();
  }
});

test("a loading, crashed or destroyed page is not asked", () => {
  for (const [name, change] of /** @type {const} */ ([
    ["loading", (/** @type {ReturnType<typeof setup>} */ s) => (s.webContents.loading = true)],
    ["crashed", (/** @type {ReturnType<typeof setup>} */ s) => (s.webContents.crashed = true)],
    ["destroyed", (/** @type {ReturnType<typeof setup>} */ s) => (s.win.destroyed = true)],
  ])) {
    const s = setup();
    change(s);
    const proceed = mock.fn();
    s.guard.guarded(proceed);
    assert.equal(proceed.mock.callCount(), 1, name);
    assert.deepEqual(s.sent, [], name);
  }
});

test("replies with the wrong id, an unknown state, or from another sender or origin change nothing", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { guard, reply } = setup();
    const proceed = mock.fn();
    guard.guarded(proceed);
    reply(99, "clear");
    reply(1, "bogus");
    reply(1, undefined);
    reply("1", "clear");
    reply(1, "clear", { sender: { id: "other" } });
    reply(1, "clear", { senderFrame: { url: "http://127.0.0.1:43210/" } });
    assert.equal(proceed.mock.callCount(), 0);
    reply(1, "clear");
    assert.equal(proceed.mock.callCount(), 1);
  } finally {
    mock.timers.reset();
  }
});

test("a newer request replaces an open one; once leaving nothing is asked again", () => {
  const { guard, sent, reply } = setup();
  const first = mock.fn();
  const second = mock.fn();
  guard.guarded(first);
  reply(1, "asking");
  guard.guarded(second); // e.g. Ctrl+Q again while the question is up, or before Keep editing reached main
  assert.deepEqual(sent, [
    [CLOSE_REQUEST, 1],
    [CLOSE_REQUEST, 2],
  ]);
  reply(1, "keep"); // the old request's late answer changes nothing
  assert.equal(first.mock.callCount() + second.mock.callCount(), 0);
  reply(2, "discard");
  assert.equal(first.mock.callCount(), 0, "the newer request's action runs, once");
  assert.equal(second.mock.callCount(), 1);
  const third = mock.fn();
  guard.guarded(third);
  assert.equal(third.mock.callCount(), 1, "already leaving: no second question");
  assert.equal(sent.length, 2);
});

test("the window's close event is held until the page agrees, then lets the close through", () => {
  const { guard, win, reply } = setup();
  const prevented = mock.fn();
  guard.onWindowClose({ preventDefault: prevented });
  assert.equal(prevented.mock.callCount(), 1);
  assert.equal(win.close.mock.callCount(), 0);
  reply(1, "clear");
  assert.equal(win.close.mock.callCount(), 1, "re-closes once approved");
  const again = mock.fn();
  guard.onWindowClose({ preventDefault: again });
  assert.equal(again.mock.callCount(), 0, "the approved close is not prevented");
});

test("a reload is asked about, and leaving the window with it does not switch the guard off for a later quit", () => {
  const { guard, sent, reply } = setup();
  const reloaded = mock.fn();
  guard.guarded(reloaded, { final: false });
  reply(1, "discard");
  assert.equal(reloaded.mock.callCount(), 1, "a discarded reload proceeds");
  const quit = mock.fn();
  guard.guarded(quit);
  assert.deepEqual(sent.at(-1), [CLOSE_REQUEST, 2], "the quit is asked about, not waved through");
  assert.equal(quit.mock.callCount(), 0);
  reply(2, "keep");
  assert.equal(quit.mock.callCount(), 0);
});

test("a reload that times out leaves the app up: only a final action arms the force-exit", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const forceExit = mock.fn();
    const { guard } = setup({ forceExit, forceExitMs: 2000 });
    const reloaded = mock.fn();
    guard.guarded(reloaded, { final: false });
    mock.timers.tick(REPLY_TIMEOUT_MS);
    assert.equal(reloaded.mock.callCount(), 1, "a silent page is reloaded after the timeout");
    mock.timers.tick(10_000);
    assert.equal(forceExit.mock.callCount(), 0, "the app is not killed by a reload");
  } finally {
    mock.timers.reset();
  }
});

test("a reload does not replace a quit already waiting on the question", () => {
  const { guard, sent, reply } = setup();
  const quit = mock.fn();
  const reloaded = mock.fn();
  guard.guarded(quit);
  guard.guarded(reloaded, { final: false });
  reply(1, "discard");
  assert.equal(quit.mock.callCount(), 1, "the quit the operator asked for proceeds");
  assert.equal(reloaded.mock.callCount(), 0);
  assert.equal(sent.length, 1, "no second question was put for the ignored reload");
});
