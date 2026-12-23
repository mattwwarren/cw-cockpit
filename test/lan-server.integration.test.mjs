// The LAN controller: when it serves, why it does not, and that off means nothing is listening.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { pickPort } from "../ports.mjs";
import { until } from "./e2e/flows.mjs";
import { fakeInterfaces, HOST, LAN_ON, lanApp, listening } from "./lan-fixtures.mjs";

const GONE = `lan0 no longer has the address ${HOST}. Choose an interface again in General settings.`;
const unsaved = (/** @type {string} */ reason) =>
  `LAN access is off for now, but the setting could not be saved, so it turns on again at the next start: ${reason}`;

/** Collects what is printed while `run` runs. */
async function logged(t, run) {
  /** @type {string[]} */
  const lines = [];
  for (const level of /** @type {const} */ (["log", "warn", "error"]))
    t.mock.method(console, level, (/** @type {unknown[]} */ ...args) => void lines.push(args.join(" ")));
  await run(lines);
  t.mock.restoreAll();
  return lines;
}

test("no lan setting, a switch that is off, or no config file: nothing listens and nothing failed", async (t) => {
  for (const lan of [undefined, {}, { ...LAN_ON, enabled: false }, { enabled: "yes" }]) {
    const a = await lanApp(t, { lan });
    await a.lan.apply();
    assert.deepEqual(a.lan.status(), { state: "off" }, JSON.stringify(lan));
    assert.equal(a.lan.url(), null);
  }
  const broken = await lanApp(t);
  writeFileSync(broken.home.config, '{ "lan": {');
  await broken.lan.apply();
  assert.deepEqual(broken.lan.status(), { state: "off" });
});

test("on: it serves on the chosen address, says where, and the log holds no token", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  const lines = await logged(t, async (printed) => {
    await a.lan.apply();
    const { port, token } = a.lanTarget();
    assert.deepEqual(a.lan.status(), { state: "on", interface: "lan0", address: HOST, port });
    assert.equal(a.lan.url(), `http://${HOST}:${port}/?t=${token}`);
    assert.match(token, /^[0-9a-f]{32}$/);
    assert.equal((await a.call({ port, token }, "/api/launchers")).body.shellAccess, false);
    await a.lan.stop();
    assert.equal(await listening(port), false);
    assert.deepEqual(a.lan.status(), { state: "off" });
    assert.deepEqual(printed, [
      `cw-cockpit: LAN access on at http://${HOST}:${port} (lan0)`,
      "cw-cockpit: LAN access off",
    ]);
  });
  assert.ok(!lines.some((line) => /[0-9a-f]{32}|cw-cockpit listening:/.test(line)));
});

test("COCKPIT_ALLOW_LAN_LAUNCH reaches the LAN listener as shell access", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, shellAccess: true });
  await a.lan.apply();
  const { body } = await a.call(a.lanTarget(), "/api/launchers");
  assert.deepEqual([body.shellAccess, body.claudeAttach], [true, true]);
});

test("an address that is gone, on another interface or internal stays off and says why", async (t) => {
  const internal = [{ address: HOST, family: "IPv4", internal: true }];
  for (const [interfaces, error] of /** @type {[Record<string, any[]>, string][]} */ ([
    [{}, GONE],
    [{ wlan0: fakeInterfaces().lan0 }, GONE],
    [{ lan0: internal }, `${HOST} is an internal address and cannot serve the LAN.`],
  ])) {
    const a = await lanApp(t, { lan: LAN_ON, interfaces });
    const lines = await logged(t, () => a.lan.apply());
    assert.deepEqual(a.lan.status(), { state: "failed", interface: "lan0", address: HOST, error });
    assert.equal(a.lan.url(), null);
    assert.deepEqual(lines, [`cw-cockpit: LAN access stopped: ${error}`]);
  }
});

test("a hand edit that turned on an unusable setting fails with the setting's problem", async (t) => {
  for (const [lan, error] of /** @type {[unknown, string][]} */ ([
    [{ enabled: true }, "lan.interface: Choose a network interface before turning LAN access on."],
    [
      { enabled: true, interface: { name: "lan0", address: "0.0.0.0" } },
      "lan.interface: a wildcard address is not allowed",
    ],
  ])) {
    const a = await lanApp(t, { lan });
    await a.lan.apply();
    assert.deepEqual([a.lan.status().state, a.lan.status().error], ["failed", error]);
  }
});

test("a taken port falls back to a free one; an address that cannot be bound fails without throwing", async (t) => {
  const taken = await pickPort(0);
  const other = createServer().listen(taken, HOST);
  await new Promise((resolve) => other.once("listening", resolve));
  t.after(() => other.close());
  const a = await lanApp(t, { lan: LAN_ON, preferredPort: taken });
  await a.lan.apply();
  assert.equal(a.lan.status().state, "on");
  assert.notEqual(a.lan.status().port, taken);

  const free = await pickPort(0);
  const preferred = await lanApp(t, { lan: LAN_ON, preferredPort: free });
  await preferred.lan.apply();
  assert.equal(preferred.lan.status().port, free);

  // TEST-NET-1: never this machine's address, so the bind is refused.
  const absent = "192.0.2.1";
  const lan = { enabled: true, interface: { name: "lan0", address: absent } };
  const b = await lanApp(t, { lan, interfaces: fakeInterfaces(absent), preferredPort: 24822 });
  await b.lan.apply();
  assert.equal(b.lan.status().state, "failed");
  assert.match(b.lan.status().error ?? "", /^could not listen on 192\.0\.2\.1:24822: .*EADDRNOTAVAIL/);
});

test("losing the address stops a running server; its return does not start it again", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, revalidateMs: 20 });
  await a.lan.apply();
  const { port } = a.lanTarget();
  const address = a.interfaces.lan0;
  delete a.interfaces.lan0;
  await until("the safety stop", () => a.lan.status().state === "failed", 5000);
  assert.equal(a.lan.status().error, GONE);
  assert.equal(await listening(port), false);
  if (address) a.interfaces.lan0 = address;
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(a.lan.status().state, "failed");
});

test("the token is new on every enable, survives an unchanged apply, and is in no file", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  await a.lan.apply();
  const first = a.lanTarget();
  await a.lan.apply();
  assert.deepEqual(a.lanTarget(), first, "the same address: nothing restarts");
  await a.lan.stop();
  await a.lan.apply();
  const second = a.lanTarget();
  assert.notEqual(second.token, first.token);
  await a.lan.turnOff();
  for (const name of readdirSync(a.home.dir, { recursive: true, encoding: "utf8" })) {
    const path = join(a.home.dir, name);
    if (!statSync(path).isFile()) continue;
    const text = readFileSync(path, "utf8");
    for (const { token } of [first, second]) assert.ok(!text.includes(token), name);
  }
});

test("a changed interface name moves the server to a new token", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, interfaces: { ...fakeInterfaces(), wlan0: fakeInterfaces().lan0 ?? [] } });
  await a.lan.apply();
  const first = a.lanTarget();
  a.writeConfig({ ...a.readConfig(), lan: { ...LAN_ON, interface: { name: "wlan0", address: HOST } } });
  await a.lan.apply();
  assert.equal(a.lan.status().interface, "wlan0");
  assert.notEqual(a.lanTarget().token, first.token);
  assert.equal(await listening(first.port), false);
});

test("turnOff closes, then saves enabled: false and keeps the chosen interface", async (t) => {
  /** @type {unknown[]} */
  const seen = [];
  const a = await lanApp(t, { lan: LAN_ON, onClose: () => void seen.push(a.readConfig().lan.enabled) });
  await a.lan.apply();
  assert.equal(await a.lan.turnOff(), null);
  assert.deepEqual(seen, [true], "the file still said on while the listener closed");
  assert.deepEqual(a.readConfig().lan, { ...LAN_ON, enabled: false });
  assert.deepEqual(a.lan.status(), { state: "off" });
});

test("a turn-off that cannot be saved is off now and says it comes back", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  await a.lan.apply();
  const { port } = a.lanTarget();
  writeFileSync(a.home.config, "{ not json");
  assert.match((await a.lan.turnOff()) ?? "", /^LAN access is off for now.*not a JSON object$/);
  assert.equal(a.lan.status().state, "failed");
  assert.equal(await listening(port), false);

  const rewrite = async () => {
    throw new Error("disk full");
  };
  const b = await lanApp(t, { lan: LAN_ON, rewrite });
  await b.lan.apply();
  const target = b.lanTarget();
  const lines = await logged(t, async () => {
    assert.equal(await b.lan.turnOff(), unsaved("disk full"));
  });
  assert.equal(await listening(target.port), false);
  assert.deepEqual(b.lan.status(), { state: "failed", error: unsaved("disk full") });
  assert.ok(lines.includes("cw-cockpit: LAN access could not be turned off in the config: disk full"));
});

test("an apply that slips in while the turn-off is being saved does not leave the listener open", async (t) => {
  /** @type {Promise<void> | undefined} */
  let applied;
  const rewrite = async () => {
    applied = a.lan.apply(); // the file still says on
    await applied;
    throw new Error("disk full");
  };
  const a = await lanApp(t, { lan: LAN_ON, rewrite });
  await a.lan.apply();
  await a.lan.turnOff();
  await applied;
  assert.equal(a.lan.url(), null);
  assert.equal(a.lan.status().state, "failed");
});

test("turning off what is off already leaves the file alone", async (t) => {
  const a = await lanApp(t, { lan: { ...LAN_ON, enabled: false } });
  const before = readFileSync(a.home.config, "utf8");
  assert.equal(await a.lan.turnOff(), null);
  assert.equal(readFileSync(a.home.config, "utf8"), before);
});

test("the address check does not keep the process alive, ends with the server, and copes with a late tick", async (t) => {
  const set = t.mock.method(globalThis, "setInterval");
  const clear = t.mock.method(globalThis, "clearInterval");
  const a = await lanApp(t, { lan: LAN_ON, revalidateMs: 1 });
  await a.lan.apply();
  const timer = /** @type {NodeJS.Timeout} */ (set.mock.calls.find((call) => call.arguments[1] === 1)?.result);
  assert.equal(timer.hasRef(), false);
  // Ticks during these turns wait behind the stop, and then find no server: an error would fail the test.
  const turns = Array.from({ length: 50 }, () => a.lan.apply());
  await Promise.all([...turns, a.lan.stop()]);
  await a.lan.stop();
  assert.ok(clear.mock.calls.some((call) => call.arguments[0] === timer));
});
