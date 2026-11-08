// ipc.mjs is the only door from the page into the main process. Fake ipcMain and window; no Electron.

import assert from "node:assert/strict";
import { test } from "node:test";
import { isOwnOrigin, isWebUrl, onFromPage } from "../ipc.mjs";

const ORIGIN = "http://127.0.0.1:1234";

test("isOwnOrigin compares parsed origins, not string prefixes", () => {
  assert.equal(isOwnOrigin(`${ORIGIN}/?t=abc`, ORIGIN), true);
  assert.equal(isOwnOrigin(`${ORIGIN}`, ORIGIN), true);
  assert.equal(isOwnOrigin("http://127.0.0.1:12345/", ORIGIN), false, "a longer port starts with ours");
  assert.equal(isOwnOrigin("http://127.0.0.1:1234.evil.example/", ORIGIN), false);
  assert.equal(isOwnOrigin("http://127.0.0.1:1234@evil.example/", ORIGIN), false, "userinfo is not the host");
  assert.equal(isOwnOrigin("https://127.0.0.1:1234/", ORIGIN), false, "scheme counts");
  assert.equal(isOwnOrigin("http://localhost:1234/", ORIGIN), false, "host counts");
  assert.equal(isOwnOrigin("file:///etc/passwd", ORIGIN), false);
  assert.equal(isOwnOrigin("about:blank", ORIGIN), false);
});

test("isOwnOrigin refuses anything that is not a parseable string", () => {
  for (const value of ["", "not a url", undefined, null, 1234, {}, [ORIGIN], { toString: () => ORIGIN }]) {
    assert.equal(isOwnOrigin(value, ORIGIN), false);
  }
});

test("isWebUrl lets only http and https leave the window", () => {
  assert.equal(isWebUrl("https://example.com/x"), true);
  assert.equal(isWebUrl("http://example.com"), true);
  for (const value of [
    "file:///etc/passwd",
    "javascript:alert(1)",
    "ms-msdt:/x",
    "smb://host/share",
    "",
    "x",
    null,
    7,
  ]) {
    assert.equal(isWebUrl(value), false, String(value));
  }
});

/** A fake ipcMain keeping the registered handlers, and a fake window. */
function setup() {
  /** @type {Record<string, (event: object, ...args: unknown[]) => void>} */
  const handlers = {};
  const ipcMain = {
    on: (/** @type {string} */ channel, /** @type {(event: object, ...args: unknown[]) => void} */ fn) => {
      handlers[channel] = fn;
    },
  };
  const win = { destroyed: false, isDestroyed: () => win.destroyed, webContents: { id: "ours" } };
  /** @type {unknown[][]} */
  const received = [];
  onFromPage(
    { ipcMain: /** @type {never} */ (ipcMain), win: /** @type {never} */ (win), origin: ORIGIN },
    "chan",
    (...args) => received.push(args),
  );
  const send = (/** @type {object} */ overrides = {}, /** @type {unknown[]} */ args = ["a", 1]) =>
    handlers.chan?.({ sender: win.webContents, senderFrame: { url: `${ORIGIN}/` }, ...overrides }, ...args);
  return { win, received, send };
}

test("onFromPage passes the arguments of a message from our own window's own-origin frame", () => {
  const { received, send } = setup();
  send();
  assert.deepEqual(received, [["a", 1]]);
});

test("onFromPage drops a message from another sender", () => {
  const { received, send } = setup();
  send({ sender: { id: "other" } });
  send({ sender: null });
  send({ sender: undefined });
  assert.deepEqual(received, []);
});

test("onFromPage drops a message from a frame on another origin, or with no frame", () => {
  const { received, send } = setup();
  send({ senderFrame: { url: "http://127.0.0.1:12345/" } });
  send({ senderFrame: { url: "https://example.com/" } });
  send({ senderFrame: { url: "" } });
  send({ senderFrame: null });
  send({ senderFrame: undefined });
  assert.deepEqual(received, []);
});

test("onFromPage drops everything once the window is destroyed", () => {
  const { received, send, win } = setup();
  win.destroyed = true;
  send();
  assert.deepEqual(received, []);
});
