import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { DEFAULT_DESKTOP_PORT, parseDebugPort, parsePreferredPort, pickPort } from "../ports.mjs";

/** Occupy a port on loopback. @returns {Promise<{ port: number, close: () => Promise<void> }>} */
const occupy = (port = 0) =>
  new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const addr = server.address();
      if (addr === null || typeof addr === "string") return reject(new Error("no address"));
      resolve({ port: addr.port, close: () => new Promise((r) => server.close(() => r())) });
    });
  });

test("pickPort returns the preferred port when it is free, and the same one every time", async () => {
  // Free a port, then ask for it. Other test files grab ephemeral ports concurrently, so retry a
  // few times instead of assuming nothing can take it in between.
  let lastError;
  for (let attempt = 0; attempt < 5; attempt++) {
    const holder = await occupy();
    const free = holder.port;
    await holder.close();
    const first = await pickPort(free);
    if (first !== free) {
      lastError = `asked for ${free}, got ${first}`;
      continue;
    }
    assert.equal(
      await pickPort(free),
      free,
      "stable across calls: this is what keeps the origin (and saved layout) stable",
    );
    return;
  }
  assert.fail(`never got the preferred port back: ${lastError}`);
});

test("pickPort falls back to a different, free port when the preferred one is taken", async () => {
  const taken = await occupy();
  try {
    const port = await pickPort(taken.port);
    assert.notEqual(port, taken.port);
    assert.ok(port > 0 && port < 65536);
  } finally {
    await taken.close();
  }
});

test("pickPort tolerates nonsense preferences by falling back to any free port", async () => {
  for (const bad of [0, -1, 70000, 1.5, Number.NaN]) {
    const port = await pickPort(bad);
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536, String(bad));
  }
});

test("the default desktop port is a fixed, non-ephemeral number", () => {
  assert.ok(Number.isInteger(DEFAULT_DESKTOP_PORT));
  assert.ok(
    DEFAULT_DESKTOP_PORT > 1024 && DEFAULT_DESKTOP_PORT < 32768,
    "outside the OS ephemeral range, so it is not handed out at random",
  );
});

test("COCKPIT_DESKTOP_PORT: unset uses the default, a valid value is used, garbage is reported (not silently randomised)", () => {
  assert.deepEqual(parsePreferredPort(undefined), { port: DEFAULT_DESKTOP_PORT });
  assert.deepEqual(parsePreferredPort("30001"), { port: 30001 });
  for (const bad of ["", "  ", "abc", "-5", "70000", "1.5", "3e3x"]) {
    const r = parsePreferredPort(bad);
    assert.equal(r.port, DEFAULT_DESKTOP_PORT, JSON.stringify(bad));
    assert.match(r.warning ?? "", /ignoring COCKPIT_DESKTOP_PORT/, JSON.stringify(bad));
  }
});

test("COCKPIT_DESKTOP_PORT=0 means any free port, never the stable one (tests and ad-hoc runs)", async () => {
  assert.deepEqual(parsePreferredPort("0"), { port: 0 });
  // Even with the stable port free, 0 must not land on it: a test window holding it makes the
  // operator's next launch fall back to a random origin and lose the saved pane layout.
  for (let i = 0; i < 5; i++) assert.notEqual(await pickPort(parsePreferredPort("0").port), DEFAULT_DESKTOP_PORT);
});

test("COCKPIT_REMOTE_DEBUG_PORT: unset or empty is off, a valid port turns it on, garbage is reported and stays off", () => {
  assert.deepEqual(parseDebugPort(undefined), { port: null });
  assert.deepEqual(parseDebugPort(""), { port: null });
  assert.deepEqual(parseDebugPort("9222"), { port: 9222 });
  for (const bad of ["  ", "abc", "0", "-5", "70000", "1.5"]) {
    const r = parseDebugPort(bad);
    assert.equal(r.port, null, JSON.stringify(bad));
    assert.match(r.warning ?? "", /ignoring COCKPIT_REMOTE_DEBUG_PORT/, JSON.stringify(bad));
  }
});
