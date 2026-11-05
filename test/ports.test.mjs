import assert from "node:assert/strict";
import { createServer } from "node:net";
import { test } from "node:test";
import { DEFAULT_DESKTOP_PORT, pickPort } from "../ports.mjs";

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
  const holder = await occupy(); // find a free port by taking and releasing one
  const free = holder.port;
  await holder.close();
  assert.equal(await pickPort(free), free);
  assert.equal(
    await pickPort(free),
    free,
    "stable across calls: this is what keeps the origin (and saved layout) stable",
  );
});

test("pickPort falls back to a different, free port when the preferred one is taken", async () => {
  const taken = await occupy();
  try {
    const port = await pickPort(taken.port);
    assert.notEqual(port, taken.port);
    assert.ok(port > 0 && port < 65536);
    const check = await occupy(port); // it really was free
    await check.close();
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
