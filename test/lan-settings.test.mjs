// What the server checks about the `lan` setting: the live interfaces, who may save a change, and the
// config rewrite that turning off uses.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { MAX_CONFIG_BYTES, rewriteConfigText } from "../config-editor.mjs";
import { listLanInterfaces, liveAddressProblem, readLan, saveLauncherConfig } from "../lan-settings.mjs";
import { RequestError } from "../launcher.mjs";

const dir = mkdtempSync(join(tmpdir(), "cockpit-lan-settings-"));
after(() => rmSync(dir, { recursive: true, force: true }));
let serial = 0;
/** A config file holding `content` (text as it is, an object as a valid config; undefined: no file). */
function configFile(/** @type {unknown} */ content) {
  const path = join(dir, `config-${++serial}.json`);
  if (typeof content === "string") writeFileSync(path, content, { mode: 0o644 });
  else if (content) writeFileSync(path, configText(/** @type {any} */ (content)), { mode: 0o644 });
  return path;
}
const configText = (extra = {}) => JSON.stringify({ root: dir, ...extra });

const LAN0 = { name: "lan0", address: "192.0.2.7" };
const ON = { enabled: true, interface: LAN0 };
const entry = (/** @type {string} */ address, over = {}) =>
  /** @type {any} */ ({ address, family: "IPv4", internal: false, ...over });

test("listLanInterfaces offers external IPv4 addresses only, each with its interface's name", () => {
  assert.deepEqual(
    listLanInterfaces({
      lo: [entry("127.0.0.1", { internal: true })],
      lan0: [entry("fe80::1", { family: "IPv6" }), entry("192.0.2.7"), entry("192.0.2.8")],
      down0: undefined,
    }),
    [LAN0, { name: "lan0", address: "192.0.2.8" }],
  );
});

test("liveAddressProblem needs the name and the address together, IPv4 and not internal", () => {
  assert.equal(liveAddressProblem(LAN0, { lan0: [entry("192.0.2.7")] }), null);
  const gone = "lan0 no longer has the address 192.0.2.7. Choose an interface again in General settings.";
  for (const live of [
    {},
    { lan0: [entry("192.0.2.8")] },
    { wlan0: [entry("192.0.2.7")] },
    { lan0: [entry("192.0.2.7", { family: "IPv6" })] },
  ])
    assert.equal(liveAddressProblem(LAN0, live), gone, JSON.stringify(live));
  assert.equal(
    liveAddressProblem(LAN0, { lan0: [entry("192.0.2.7", { internal: true })] }),
    "192.0.2.7 is an internal address and cannot serve the LAN.",
  );
});

/** A save of `lan` over `path`, as the route makes it. */
const save = (
  /** @type {string} */ path,
  /** @type {unknown} */ lan,
  /** @type {{ lanBase?: unknown, mayManageLan?: boolean }} */ { mayManageLan = true, ...opts } = {},
) => saveLauncherConfig({ path, text: configText(lan ? { lan } : {}), lan: null, mayManageLan, ...opts });
const refused = (/** @type {number} */ status, /** @type {string} */ message) => (/** @type {unknown} */ err) =>
  err instanceof RequestError && err.status === status && err.message === message;
const denied = refused(403, "LAN settings can only be changed from the desktop app or a loopback address");
const stale = refused(409, "LAN settings changed since this editor loaded them; close the editor and open it again");

test("a save that leaves `lan` alone needs no base and no right to manage it", async () => {
  const path = configFile({ lan: ON });
  assert.equal((await save(path, { interface: { ...LAN0 }, enabled: true }, { mayManageLan: false })).saved, true);
  assert.equal((await save(configFile({}), {}, { mayManageLan: false })).saved, true, "an empty block is no block");
  assert.equal((await save(configFile({ lan: {} }), undefined, { mayManageLan: false })).saved, true);
});

test("a listener that may not manage LAN cannot change it, whatever base it sends", async () => {
  const path = configFile({ lan: ON });
  const before = readFileSync(path, "utf8");
  await assert.rejects(save(path, undefined, { mayManageLan: false, lanBase: ON }), denied);
  await assert.rejects(save(path, { ...ON, enabled: false }, { mayManageLan: false, lanBase: ON }), denied);
  assert.equal(readFileSync(path, "utf8"), before);
});

test("padding, which the comparison trims away, is refused before it can be written", async () => {
  const path = configFile({ lan: ON });
  const before = readFileSync(path, "utf8");
  for (const name of ["lan0 ", " lan0"]) {
    const result = await save(path, { ...ON, interface: { ...LAN0, name } }, { mayManageLan: false });
    assert.equal(result.saved, false, JSON.stringify(name));
    assert.deepEqual(result.validation.problems, ["lan.interface: the name must not start or end with a space"]);
  }
  assert.equal(readFileSync(path, "utf8"), before);
});

test("a change must be based on the `lan` that is on disk", async () => {
  const path = configFile({ lan: ON });
  await assert.rejects(save(path, undefined), stale, "no base");
  await assert.rejects(save(path, undefined, { lanBase: null }), stale);
  await assert.rejects(save(path, undefined, { lanBase: { ...ON, enabled: false } }), stale);
  assert.deepEqual(await readLan(path), ON);
  assert.equal((await save(path, undefined, { lanBase: ON })).saved, true);
  assert.equal(await readLan(path), null);
  await assert.rejects(save(path, ON), stale, "a missing base is not the same as none on disk");
  assert.equal((await save(path, ON, { lanBase: {} })).saved, true, "an empty block equals an absent one");
});

test("a recovery save over a missing, unparsable or oversized file goes through: it holds no `lan`", async () => {
  const broken = {
    missing: undefined,
    unparsable: '{ "lan": { "enabled": true',
    "not an object": "[1]",
    oversized: JSON.stringify({ root: dir, lan: ON, pad: "x".repeat(MAX_CONFIG_BYTES) }),
  };
  for (const [name, content] of Object.entries(broken)) {
    const path = configFile(content);
    assert.equal(await readLan(path), null, name);
    assert.equal((await save(path, undefined)).saved, true, `${name}: defaults, no base`);
    const again = configFile(content);
    assert.equal((await save(again, ON, { lanBase: null })).saved, true, `${name}: turned on in the same save`);
    await assert.rejects(save(configFile(content), ON, { mayManageLan: false, lanBase: null }), denied, name);
  }
});

test("an invalid config is refused with its problems before the LAN rules or the LAN server are asked", async () => {
  const path = configFile({ lan: ON });
  let stops = 0;
  const lan = /** @type {any} */ ({ stop: async () => void stops++ });
  const result = await saveLauncherConfig({ path, text: "{", lanBase: undefined, mayManageLan: true, lan });
  assert.equal(result.saved, false);
  assert.match(result.validation.problems[0] ?? "", /^invalid JSON/);
  assert.equal(stops, 0);
});

test("a write that fails after LAN was closed is reported only when LAN was on in the file", async () => {
  /** @type {string[]} */
  const reported = [];
  const lan = /** @type {any} */ ({
    stop: async () => {},
    apply: async () => {},
    reportUnsaved: async (/** @type {string} */ reason) => void reported.push(reason),
  });
  for (const [disk, expected] of /** @type {[any, number][]} */ ([
    [ON, 1],
    [undefined, 0],
  ])) {
    reported.length = 0;
    const path = configFile(disk ? { lan: disk } : {});
    mkdirSync(`${path}.bak`); // the backup cannot replace a directory
    await assert.rejects(
      saveLauncherConfig({ path, text: configText(), lanBase: disk ?? null, mayManageLan: true, lan }),
    );
    assert.equal(reported.length, expected);
  }
});

test("rewriteConfigText edits the file, backs it up and keeps it private", async () => {
  const path = configFile({ lan: ON, extra: 1 });
  const before = readFileSync(path, "utf8");
  await rewriteConfigText(path, (config) => ({ ...config, lan: { ...ON, enabled: false } }));
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
    root: dir,
    lan: { ...ON, enabled: false },
    extra: 1, // a problem elsewhere in the file does not stand in the way
  });
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(readFileSync(`${path}.bak`, "utf8"), before);
  assert.equal(statSync(`${path}.bak`).mode & 0o777, 0o600);
});

test("rewriteConfigText leaves a missing file missing, writes nothing for null, refuses what it cannot read", async () => {
  const missing = configFile(undefined);
  await rewriteConfigText(missing, () => assert.fail("nothing to edit"));
  assert.equal(existsSync(missing), false);

  const same = configFile({});
  await rewriteConfigText(same, () => null);
  assert.equal(existsSync(`${same}.bak`), false);

  const secret = '{ "env": { "KEY": "hunter2" ';
  for (const text of [secret, "[1]"]) {
    const path = configFile(text);
    await assert.rejects(
      rewriteConfigText(path, (config) => config),
      (err) => err instanceof Error && /not a JSON object/.test(err.message) && !err.message.includes("hunter2"),
    );
    assert.equal(readFileSync(path, "utf8"), text);
  }
});

test("a rewrite waits its turn behind a save", async () => {
  const path = configFile({});
  const saving = save(path, ON, { lanBase: null });
  await rewriteConfigText(path, (config) => {
    assert.deepEqual(config.lan, ON, "it sees what the save wrote");
    return null;
  });
  await saving;
});
