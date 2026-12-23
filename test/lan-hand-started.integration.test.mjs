// `node server.mjs` started by hand: attaching to Claude off loopback needs the opt-in, and the `lan`
// setting is the desktop app's, so this server ignores it but can still save it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { COCKPIT_TEST_TOKEN, rawRequest, rawUpgrade, startCockpit } from "./http-fixtures.mjs";

const host = "127.0.0.1";
const LAN_ON = { enabled: true, interface: { name: "lan0", address: "192.0.2.7" } };
const CLAUDE = `/pty?kind=claude&id=0123abcd&t=${COCKPIT_TEST_TOKEN}`;

/** @param {number} port @param {string} path @param {unknown} [body] */
async function call(port, path, body) {
  const answer = await rawRequest({
    host,
    port,
    path: `${path}?t=${COCKPIT_TEST_TOKEN}`,
    headers: { origin: `http://${host}:${port}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
  });
  return { status: answer.status, body: JSON.parse(answer.body.toString()) };
}
const attachHead = (/** @type {number} */ port) => {
  const upgrade = rawUpgrade(port, CLAUDE, { Origin: `http://${host}:${port}` });
  return upgrade.head.finally(() => upgrade.socket.destroy());
};

// 0.0.0.0 is not loopback; requests still arrive as 127.0.0.1:<port>, which the Host allowlist has.
test("off loopback without the opt-in, attaching to Claude is refused and the page is told", async (t) => {
  const { port } = await startCockpit(t, { env: { COCKPIT_HOST: "0.0.0.0" }, settings: { lan: LAN_ON } });
  assert.match(await attachHead(port), /403 Forbidden/);
  const launchers = (await call(port, "/api/launchers")).body;
  assert.deepEqual([launchers.claudeAttach, launchers.shellAccess], [false, false]);
  assert.deepEqual((await call(port, "/api/lan")).body, { manage: false, state: "off" });
  assert.equal((await call(port, "/api/lan/off", {})).status, 403);
});

test("off loopback with the opt-in, attaching to Claude is allowed", async (t) => {
  const { port } = await startCockpit(t, { env: { COCKPIT_HOST: "0.0.0.0", COCKPIT_ALLOW_LAN_LAUNCH: "1" } });
  assert.match(await attachHead(port), /101 Switching Protocols/);
  assert.equal((await call(port, "/api/launchers")).body.claudeAttach, true);
});

test("on loopback it ignores `lan` but saves it: there is no LAN server to stop, start or tell", async (t) => {
  const { port, home, output } = await startCockpit(t, { settings: { lan: LAN_ON } });
  assert.match(await attachHead(port), /101/);
  assert.deepEqual((await call(port, "/api/lan")).body, { manage: false, state: "off" });
  assert.deepEqual(await call(port, "/api/lan/off", {}), {
    status: 404,
    body: { error: "LAN access is managed by the desktop app" },
  });
  const { lan: _, ...rest } = JSON.parse(readFileSync(home.config, "utf8"));
  const saved = () => JSON.parse(readFileSync(home.config, "utf8")).lan;
  const off = { text: JSON.stringify(rest), lanBase: LAN_ON };
  assert.equal((await call(port, "/api/config", off)).status, 200);
  assert.equal(saved(), undefined);
  const on = { text: JSON.stringify({ ...rest, lan: LAN_ON }), lanBase: null };
  assert.equal((await call(port, "/api/config", on)).status, 200);
  assert.deepEqual(saved(), LAN_ON);
  assert.ok(!output().includes("LAN access"), output());
});
