// Acceptance criteria:
// - Starting Cockpit and opening a terminal makes no board-art request or cache.
// - While an authorized index request waits on Home, the focused terminal remains usable.
// - After Home returns 503, the same terminal accepts another command without refocusing.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { startHomeFixture } from "../board-art-fixtures.mjs";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("terminal stays usable during unavailable board-art refresh", async (t) => {
  const home = await startHomeFixture({ holdIndex: true, status: 503 });
  t.after(() => home.close());
  const cache = mkdtempSync(join(tmpdir(), "cockpit-art-outage-"));
  t.after(() => rmSync(cache, { recursive: true, force: true }));
  const cacheRoot = join(cache, "cw-cockpit", "board-art");
  let c;
  try {
    c = await launchCockpit({
      workspaceDirs: ["alpha"],
      env: {
        COCKPIT_ART_URL: home.url,
        XDG_CACHE_HOME: cache,
      },
    });
    await openShell(c, "alpha");
    assert.deepEqual(home.counts, { index: 0, assets: 0 });
    assert.equal(existsSync(cacheRoot), false, "ordinary startup must not create the art cache");

    const token = await c.page.evaluate(() => new URL(location.href).searchParams.get("t"));
    const indexRequest = c.page.evaluate(async (t) => {
      const response = await fetch(`/api/board-art/index.json?t=${encodeURIComponent(t)}`);
      return response.status;
    }, token);
    void indexRequest.catch(() => {}); // The page can close in cleanup before this request settles.
    await until("Home to hold the index response", () => home.indexHeld);

    await c.page.keyboard.type("echo art-outage-first");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^art-outage-first$/m);
    assert.ok(home.indexHeld, "the first command finished while Home still held the response");
    home.releaseIndex();
    assert.equal(await indexRequest, 503);
    await c.page.keyboard.type("echo art-outage-second");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^art-outage-second$/m);
    await c.shot("terminal-after-art-outage");
  } finally {
    home.releaseIndex();
    await c?.close();
  }
});
