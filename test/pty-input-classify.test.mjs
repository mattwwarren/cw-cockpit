// classifyInput (pty-input.mjs): which page input chunks are keys, and which are mouse reports,
// focus events or terminal replies that must never leave copy-mode.

import assert from "node:assert/strict";
import { test } from "node:test";
import { classifyInput } from "../pty-input.mjs";

const WHEEL_UP = "\x1b[<64;10;5M";
const WHEEL_DOWN = "\x1b[<65;10;5M";
const CLICK = "\x1b[<0;10;5M";

test("classifyInput: mouse, focus and terminal replies are not typed", () => {
  assert.deepEqual(classifyInput(WHEEL_UP), { wheelUp: true, typed: false });
  assert.deepEqual(classifyInput("\x1b[<68;10;5M"), { wheelUp: true, typed: false }, "shift+wheel up");
  assert.deepEqual(classifyInput(WHEEL_DOWN), { wheelUp: false, typed: false });
  assert.deepEqual(classifyInput(CLICK), { wheelUp: false, typed: false });
  assert.deepEqual(classifyInput("\x1b[I"), { wheelUp: false, typed: false }, "focus in");
  assert.deepEqual(classifyInput("\x1b[O"), { wheelUp: false, typed: false }, "focus out");
  assert.deepEqual(classifyInput("\x1b[?62;4c"), { wheelUp: false, typed: false }, "DA1 reply");
  assert.deepEqual(classifyInput("\x1b[>0;276;0c"), { wheelUp: false, typed: false }, "DA2 reply");
  assert.deepEqual(classifyInput("\x1b[12;40R"), { wheelUp: false, typed: false }, "CPR reply");
  assert.deepEqual(classifyInput("\x1b[?2026;2$y"), { wheelUp: false, typed: false }, "DECRPM reply");
  assert.deepEqual(classifyInput("\x1b]10;rgb:ffff/ffff/ffff\x07"), { wheelUp: false, typed: false }, "OSC BEL");
  assert.deepEqual(classifyInput("\x1b]11;rgb:0/0/0\x1b\\"), { wheelUp: false, typed: false }, "OSC ST");
  assert.deepEqual(classifyInput("\x1bP>|xterm\x1b\\"), { wheelUp: false, typed: false }, "DCS reply");
});

test("classifyInput: unrecognised private CSI and window reports default to not typed", () => {
  assert.deepEqual(classifyInput("\x1b[?1u"), { wheelUp: false, typed: false });
  assert.deepEqual(classifyInput("\x1b[?5n"), { wheelUp: false, typed: false });
  assert.deepEqual(classifyInput("\x1b[8;24;80t"), { wheelUp: false, typed: false });
});

test("classifyInput: keys, paste and modified F3 are typed", () => {
  for (const key of ["a", "\r", "\x03", "\x7f", "\x1b[A", "\x1b[3~", "\x1bOA", "\x1b[200~pasted\x1b[201~"]) {
    assert.deepEqual(classifyInput(key), { wheelUp: false, typed: true }, JSON.stringify(key));
  }
  // ESC [ 1 ; 2 R is a modified F3, not a cursor-position reply.
  assert.deepEqual(classifyInput("\x1b[1;2R"), { wheelUp: false, typed: true });
  assert.deepEqual(classifyInput(`${WHEEL_UP}a`), { wheelUp: true, typed: true }, "a key mixed with a mouse report");
});
