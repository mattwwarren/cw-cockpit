// The pure rules of the `lan` setting (public/lib/lan.js), and how the editor's document treats it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CONFIG_SCHEMA, validateConfigText } from "../config-editor.mjs";
import { createEditorState } from "../public/features/config-editor/state.js";
import { hydrate, toDocument } from "../public/lib/config-doc.js";
import { LAN_MANAGE_DENIED, lanPickerView, lanProblems } from "../public/lib/lan.js";

const LAN0 = { name: "lan0", address: "192.0.2.7" };

test("lanProblems: every wrong shape has its own sentence, and a usable block has none", () => {
  const cases = /** @type {[unknown, string[]][]} */ ([
    [undefined, []],
    [{}, []],
    [{ enabled: false }, []],
    [{ interface: LAN0 }, []],
    [{ enabled: true, interface: LAN0 }, []],
    ["on", ["lan: must be an object"]],
    [null, ["lan: must be an object"]],
    [[], ["lan: must be an object"]],
    [{ port: 1 }, ['lan: unknown key "port" (expected enabled, interface)']],
    [{ enabled: "yes" }, ["lan.enabled: must be true or false"]],
    [{ enabled: true }, ["lan.interface: Choose a network interface before turning LAN access on."]],
    ...[
      "lan0",
      null,
      {},
      { name: "lan0" },
      { address: "192.0.2.7" },
      { name: "", address: "192.0.2.7" },
      { ...LAN0, port: 1 },
    ].map((value) => [{ interface: value }, ["lan.interface: needs a name and an address"]]),
    ...["wlan0 ", " wlan0", "wlan0\t", "wlan0\n", "  "].map((name) => [
      { interface: { name, address: "192.0.2.7" } },
      ["lan.interface: the name must not start or end with a space"],
    ]),
    ...[" 192.0.2.7", "192.0.2.7\n", "  "].map((address) => [
      { interface: { name: "lan0", address } },
      ["lan.interface: use an IPv4 address"],
    ]),
    ...["host.example", "fe80::1", "::", "192.0.2", "192.0.2.256", "192.0.2.7 ", "010.0.0.1", "192.0.2.7."].map(
      (address) => [{ interface: { name: "lan0", address } }, ["lan.interface: use an IPv4 address"]],
    ),
    ...["0.0.0.0", "255.255.255.255"].map((address) => [
      { enabled: true, interface: { name: "lan0", address } },
      ["lan.interface: a wildcard address is not allowed"],
    ]),
  ]);
  for (const [value, expected] of cases) assert.deepEqual(lanProblems(value), expected, JSON.stringify(value));
});

test("the config validator refuses a switch turned on without an interface", async () => {
  const problems = async (/** @type {unknown} */ lan) =>
    (await validateConfigText(JSON.stringify({ root: "/tmp", lan }))).problems;
  assert.deepEqual(await problems({ enabled: true }), [
    "lan.interface: Choose a network interface before turning LAN access on.",
  ]);
  assert.deepEqual(await problems({ enabled: "yes" }), ["lan.enabled: must be true or false"], "said once");
  assert.deepEqual(await problems({ enabled: true, interface: LAN0 }), []);
});

/** The picker of a page that may choose. */
function picker(/** @type {import("../public/lib/lan.js").LanInterface[]} */ interfaces, /** @type {unknown} */ saved) {
  const { value, hint, options } = lanPickerView({ manage: true, interfaces, saved });
  assert.ok(options);
  return { value, hint, options };
}

test("the picker lists each interface by name and address, after a placeholder", () => {
  const view = picker([LAN0], undefined);
  assert.deepEqual(
    view.options.map((o) => o.label),
    ["Choose an interface…", "lan0 (192.0.2.7)"],
  );
  assert.equal(view.value, view.options[0]?.value);
  assert.deepEqual(
    view.options.map((o) => o.choice),
    [undefined, LAN0],
  );
  const chosen = picker([LAN0], LAN0);
  assert.equal(chosen.options.length, 2, "a present one is not listed twice");
  assert.equal(chosen.value, chosen.options[1]?.value);
});

test("a saved interface that is gone stays listed and says so; both its name and address must match", () => {
  for (const interfaces of [[], [{ ...LAN0, name: "wlan0" }], [{ ...LAN0, address: "192.0.2.8" }]]) {
    const view = picker(interfaces, LAN0);
    const shown = view.options.find((o) => o.value === view.value);
    assert.equal(shown?.label, "lan0 (192.0.2.7) - not present");
    assert.deepEqual(shown?.choice, LAN0);
  }
});

test("an empty list says so only to a page that was given the real list", () => {
  const empty = "No network interface with an IPv4 address was found.";
  assert.equal(picker([], undefined).hint, empty);
  assert.notEqual(picker([LAN0], undefined).hint, empty);
  const withheld = lanPickerView({ manage: false, interfaces: [], saved: LAN0 });
  assert.deepEqual([withheld.options, withheld.value], [null, "lan0 (192.0.2.7)"], "nothing says it is not present");
  assert.equal(withheld.hint, "LAN settings can only be changed from the desktop app or a loopback address");
  assert.equal(withheld.hint, LAN_MANAGE_DENIED);
  assert.equal(lanPickerView({ manage: false, interfaces: [], saved: undefined }).value, "Not set");
});

test("the editor keeps, sets and clears the interface, and shows its problem on the picker", () => {
  const editor = createEditorState("launchers");
  const raw = { root: "/tmp", default: "a", launchers: [{ id: "a", command: null }], lan: { interface: LAN0 } };
  editor.load(hydrate(raw, "launchers", CONFIG_SCHEMA).doc, {
    path: "/tmp/config.json",
    exists: true,
    recovery: "",
    schema: CONFIG_SCHEMA,
    lanInterfaces: [LAN0],
    lanManage: true,
  });
  assert.deepEqual([editor.s.lanInterfaces, editor.s.lanManage], [[LAN0], true]);
  assert.deepEqual(editor.unsupported(), [], "a setting with a widget of its own is supported");
  const other = { name: "wlan0", address: "192.0.2.9" };
  editor.setCustom("lan.interface", other);
  assert.equal(editor.dirty(), true);
  assert.deepEqual(toDocument(editor.s.doc, "launchers").lan, { interface: other });
  editor.setVerdict(["lan.interface: use an IPv4 address"], false);
  assert.deepEqual(editor.s.problems.general, { "lan.interface": ["Use an IPv4 address"] });
  editor.setCustom("lan.interface", undefined);
  assert.equal(toDocument(editor.s.doc, "launchers").lan, undefined);

  editor.revert();
  editor.s.doc.settings.lan.surprise = 1;
  assert.deepEqual(editor.unsupported(), ["lan.surprise"]);
  editor.dropUnsupported();
  assert.deepEqual(toDocument(editor.s.doc, "launchers").lan, { interface: LAN0 }, "removing unknown keys keeps it");
});

test("choosing an interface replaces a lan value that was not an object", () => {
  const editor = createEditorState("launchers");
  const raw = { root: "/tmp", default: "a", launchers: [{ id: "a", command: null }], lan: "on" };
  editor.load(hydrate(raw, "launchers", CONFIG_SCHEMA).doc, {
    path: "",
    exists: true,
    recovery: "",
    schema: CONFIG_SCHEMA,
  });
  assert.deepEqual(editor.unsupported(), ["lan"]);
  editor.setCustom("lan.interface", LAN0);
  assert.deepEqual(editor.unsupported(), []);
  assert.deepEqual(toDocument(editor.s.doc, "launchers").lan, { interface: LAN0 });
});
