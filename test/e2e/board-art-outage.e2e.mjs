// Acceptance criteria:
// - Starting Cockpit and opening a terminal makes no board-art request or cache.
// - While an authorized index request waits on Home, the focused terminal remains usable.
// - After Home returns 503, the same terminal accepts another command without refocusing.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { openShell, until } from "./flows.mjs";
import { launchCockpit } from "./harness.mjs";

test("terminal stays usable during unavailable board-art refresh", async () => {
  let requests = 0;
  let release;
  let arrived;
  const waiting = new Promise((resolve) => (arrived = resolve));
  const home = createServer((_req, res) => {
    requests++;
    arrived();
    release = () => {
      if (!res.headersSent) res.writeHead(503).end();
    };
  });
  await new Promise((resolve) => home.listen(0, "127.0.0.1", () => resolve(undefined)));
  const address = home.address();
  assert.ok(address && typeof address !== "string");
  const cache = mkdtempSync(join(tmpdir(), "cockpit-art-outage-"));
  const cacheRoot = join(cache, "cw-cockpit", "board-art");
  let c;
  try {
    c = await launchCockpit({
      workspaceDirs: ["alpha"],
      env: {
        COCKPIT_ART_URL: `http://127.0.0.1:${address.port}`,
        XDG_CACHE_HOME: cache,
      },
    });
    await openShell(c, "alpha");
    assert.equal(requests, 0);
    assert.equal(existsSync(cacheRoot), false, "ordinary startup must not create the art cache");

    const token = await c.page.evaluate(() => new URL(location.href).searchParams.get("t"));
    const indexRequest = c.page.evaluate(async (t) => {
      const response = await fetch(`/api/board-art/index.json?t=${encodeURIComponent(t)}`);
      return response.status;
    }, token);
    await Promise.all([waiting, until("Home request", () => requests === 1)]);

    await c.page.keyboard.type("echo art-outage-first");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^art-outage-first$/m);
    release();
    assert.equal(await indexRequest, 503);
    await c.page.keyboard.type("echo art-outage-second");
    await c.page.keyboard.press("Enter");
    await c.waitForTerminal(/^art-outage-second$/m);
    await c.shot("terminal-after-art-outage");
  } finally {
    if (release) release();
    if (c) await c.close();
    await new Promise((resolve) => home.close(resolve));
    rmSync(cache, { recursive: true, force: true });
  }
});
