// The LAN routes and the config save, seen from both listeners of one app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { rawRequest } from "./http-fixtures.mjs";
import { fakeInterfaces, HOST, LAN_ON, lanApp, listening } from "./lan-fixtures.mjs";

const DENIED = "LAN settings can only be changed from the desktop app or a loopback address";
const LAN_OFF = { ...LAN_ON, enabled: false };

test("status: both listeners say where LAN is served; only the desktop one may manage it", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  assert.deepEqual((await a.call(a.primary, "/api/lan")).body, { manage: true, state: "off" });
  await a.lan.apply();
  const target = a.lanTarget();
  const where = { state: "on", interface: "lan0", address: HOST, port: target.port };
  assert.deepEqual((await a.call(a.primary, "/api/lan")).body, { manage: true, ...where });
  const seen = await a.call(target, "/api/lan");
  assert.deepEqual(seen.body, { manage: false, ...where });
});

test("the reason LAN access failed is told only to who may manage it", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, interfaces: {} });
  await a.lan.apply();
  assert.match((await a.call(a.primary, "/api/lan")).body.error, /no longer has the address/);
  // A LAN page cannot reach a failed server, so the same request is made through a listener that may not manage.
  const { loopbackPolicy } = await import("./lan-fixtures.mjs");
  const { pickPort } = await import("../ports.mjs");
  const port = await pickPort(0);
  const other = await a.app.listen(loopbackPolicy(HOST, port, { mayManageLan: false }), port, HOST);
  t.after(() => other.close());
  const { body } = await a.call({ ...a.primary, port }, "/api/lan");
  assert.deepEqual(body, { manage: false, state: "failed", interface: "lan0", address: HOST });
});

test("the URL and Turn off are refused to a LAN page; the desktop gets both", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, shellAccess: true });
  assert.deepEqual(await a.call(a.primary, "/api/lan/url"), { status: 404, body: { error: "LAN access is off" } });
  await a.lan.apply();
  const target = a.lanTarget();
  assert.deepEqual(await a.call(target, "/api/lan/url"), { status: 403, body: { error: DENIED } });
  assert.deepEqual(await a.call(target, "/api/lan/off", {}), { status: 403, body: { error: DENIED } });
  assert.equal(await listening(target.port), true);

  assert.deepEqual(await a.call(a.primary, "/api/lan/url"), { status: 200, body: { url: a.lan.url() } });
  assert.deepEqual(await a.call(a.primary, "/api/lan/off", {}), { status: 200, body: { state: "off" } });
  assert.equal(await listening(target.port), false);
  assert.deepEqual(a.readConfig().lan, LAN_OFF);
});

test("a wrong method is a 405, a foreign Origin a 403, an unknown path under /api/lan a 404", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  await a.lan.apply();
  assert.equal((await a.call(a.primary, "/api/lan", {})).status, 405);
  assert.equal((await a.call(a.primary, "/api/lan/url", {})).status, 405);
  assert.equal((await a.call(a.primary, "/api/lan/off")).status, 405);
  const foreign = await rawRequest({
    host: HOST,
    port: a.primary.port,
    path: `/api/lan/off?t=${a.primary.token}`,
    method: "POST",
    headers: { origin: "http://evil.example", "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(foreign.status, 403);
  assert.equal(a.lan.status().state, "on");
  const path = `/api/lan/nope?t=${a.primary.token}`;
  assert.equal((await rawRequest({ host: HOST, port: a.primary.port, path })).status, 404);
});

test("a turn-off that cannot be saved is a 500 with the reason, and stays off through an unrelated save", async (t) => {
  const rewrite = async () => {
    throw new Error("disk full");
  };
  const a = await lanApp(t, { lan: LAN_ON, rewrite });
  await a.lan.apply();
  const { port } = a.lanTarget();
  const off = await a.call(a.primary, "/api/lan/off", {});
  assert.equal(off.status, 500);
  assert.match(off.body.error, /could not be saved, so it turns on again at the next start: disk full$/);
  assert.equal((await a.call(a.primary, "/api/config", a.saveBody(LAN_ON, { notesDir: "n" }))).status, 200);
  assert.equal(a.readConfig().notesDir, "n");
  assert.equal(await listening(port), false);
  assert.equal(a.lan.status().state, "failed");
});

test("after a safety stop an unrelated save does not start it, even once the address is back", async (t) => {
  const interfaces = fakeInterfaces();
  const a = await lanApp(t, { lan: LAN_ON, interfaces, revalidateMs: 20 });
  await a.lan.apply();
  const address = interfaces.lan0 ?? [];
  delete interfaces.lan0;
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(a.lan.status().state, "failed");
  interfaces.lan0 = address;
  assert.equal((await a.call(a.primary, "/api/config", a.saveBody(LAN_ON, { notesDir: "n" }))).status, 200);
  assert.equal(a.lan.url(), null);
  assert.equal(a.lan.status().state, "failed");
});

test("a save from the LAN page may not change `lan`, even with shell access; any other save is fine", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, shellAccess: true });
  await a.lan.apply();
  const target = a.lanTarget();
  assert.deepEqual(await a.call(target, "/api/config", a.saveBody(LAN_OFF)), { status: 403, body: { error: DENIED } });
  assert.deepEqual(a.readConfig().lan, LAN_ON);
  assert.equal((await a.call(target, "/api/config", a.saveBody(LAN_ON, { notesDir: "n" }))).status, 200);
  assert.equal(a.readConfig().notesDir, "n");
  assert.deepEqual(a.lanTarget(), target);

  // The same page, once the file says off: its save leaves the running server alone.
  a.writeConfig({ ...a.readConfig(), lan: LAN_OFF });
  assert.equal((await a.call(target, "/api/config", a.saveBody(LAN_OFF, { notesDir: "m" }))).status, 200);
  assert.deepEqual(a.lanTarget(), target);
});

test("a save based on an older `lan` is a 409", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON });
  const body = a.saveBody(null);
  a.writeConfig({ ...a.readConfig(), lan: LAN_OFF });
  const answer = await a.call(a.primary, "/api/config", body);
  assert.deepEqual(answer, {
    status: 409,
    body: { error: "LAN settings changed since this editor loaded them; close the editor and open it again" },
  });
  assert.deepEqual(a.readConfig().lan, LAN_OFF);
});

test("a desktop save turns LAN on, and off again by closing before the file changes", async (t) => {
  /** @type {unknown[]} */
  const seen = [];
  const a = await lanApp(t, { onClose: () => void seen.push(a.readConfig().lan) });
  assert.equal((await a.call(a.primary, "/api/config", a.saveBody(LAN_ON))).status, 200);
  const { port } = a.lanTarget();
  assert.equal(await listening(port), true);
  assert.equal((await a.call(a.primary, "/api/config", a.saveBody({ interface: LAN_ON.interface }))).status, 200);
  assert.deepEqual(seen, [LAN_ON]);
  assert.equal(await listening(port), false);
  assert.deepEqual(a.lan.status(), { state: "off" });
});

test("a turn-off from the panel and one from the editor at the same time both finish", async (t) => {
  let release = () => {};
  const gate = new Promise((resolve) => {
    release = () => resolve(undefined);
  });
  let closing = () => {};
  const reached = new Promise((resolve) => {
    closing = () => resolve(undefined);
  });
  const a = await lanApp(t, {
    lan: LAN_ON,
    onClose: () => {
      closing();
      return gate;
    },
  });
  await a.lan.apply();
  const { port } = a.lanTarget();
  const save = a.call(a.primary, "/api/config", a.saveBody(null));
  await reached; // the save holds the config queue and waits for the listener
  const off = a.call(a.primary, "/api/lan/off", {});
  await new Promise((resolve) => setTimeout(resolve, 50));
  release();
  // rawRequest gives up after 5 s, so a deadlock fails here.
  assert.deepEqual([(await save).status, (await off).status], [200, 200]);
  assert.equal(await listening(port), false);
  assert.notEqual(a.readConfig().lan?.enabled, true);
});

test("the editor gets the interface list only where it may choose from it", async (t) => {
  const a = await lanApp(t, { lan: LAN_ON, shellAccess: true });
  await a.lan.apply();
  const desktop = (await a.call(a.primary, "/api/config")).body;
  assert.deepEqual([desktop.lanManage, desktop.lanInterfaces], [true, [LAN_ON.interface]]);
  const page = (await a.call(a.lanTarget(), "/api/config")).body;
  assert.deepEqual([page.lanManage, page.lanInterfaces], [false, []]);
  const none = await lanApp(t, { interfaces: {} });
  const empty = (await none.call(none.primary, "/api/config")).body;
  assert.deepEqual([empty.lanManage, empty.lanInterfaces], [true, []]);
});
