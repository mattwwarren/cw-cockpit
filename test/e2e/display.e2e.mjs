// The private X server must not reset when its last client disconnects: a window manager that
// connects during a reset is refused with "Can't open display" (#140). A root property is the
// reading: it outlives the client that set it only if the server did not reset in between.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { killProcess, startXvfb } from "./display.mjs";

test("the display keeps its state after its last client disconnects", async () => {
  const x = await startXvfb();
  try {
    const env = { ...process.env, DISPLAY: x.display };
    const xprop = (/** @type {string[]} */ ...args) =>
      spawnSync("xprop", ["-root", ...args], { env, encoding: "utf8" });
    const set = xprop("-f", "_CW_E2E_PROBE", "8s", "-set", "_CW_E2E_PROBE", "kept");
    assert.equal(set.status, 0, set.stderr);
    assert.match(xprop("_CW_E2E_PROBE").stdout, /"kept"/);
  } finally {
    await killProcess(x.child);
  }
});
