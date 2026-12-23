import assert from "node:assert/strict";
import { test } from "node:test";
import { COCKPIT_TEST_TOKEN, rawRequest, rawUpgrade, startCockpit } from "./http-fixtures.mjs";

const host = "127.0.0.1";

test("an upgrade without a token is refused with 403", async (t) => {
  const { port } = await startCockpit(t);
  assert.match(await rawUpgrade(port, "/pty").closed, /^HTTP\/1\.1 403 Forbidden\r\n/);
});

test("a malformed upgrade target closes that socket and leaves the server running", async (t) => {
  const { server, port, output } = await startCockpit(t);
  for (const target of ["//", "//[", "http://", "http://a:99999/"]) {
    assert.equal(await rawUpgrade(port, target).closed, "", target);
    // A crashing server also closes the socket without a byte: only a further request proves it survived.
    assert.equal((await rawRequest({ host, port, path: `/?t=${COCKPIT_TEST_TOKEN}` })).status, 200, output());
    assert.equal(server.exitCode, null, output());
    assert.equal(server.signalCode, null);
  }
});
