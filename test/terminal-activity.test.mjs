import assert from "node:assert/strict";
import { test } from "node:test";
import { LIST_SEPARATOR, RequestError } from "../launcher.mjs";
import { parseChildren, terminalActivity } from "../terminal-activity.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

const PS = [
  "  100     1 tmux",
  "  200   100 bash",
  "  201   200 sleep",
  "  202   201 child-of-sleep",
  "  300   100 zsh",
].join("\n");
const panes = (/** @type {string[][]} */ rows) => rows.map((r) => r.join(LIST_SEPARATOR)).join("\n");

test("parseChildren groups command names by parent and keeps only the file name", () => {
  // Row shape captured from `ps -axo pid=,ppid=,comm=` on Linux; the path form is what macOS prints.
  const children = parseChildren(
    "      1       0 systemd\n    628       2 card1-crtc3\n     10       1 /usr/bin/node\n\n",
  );
  assert.deepEqual(children.get(0), [{ pid: 1, command: "systemd" }]);
  assert.deepEqual(children.get(2), [{ pid: 628, command: "card1-crtc3" }]);
  assert.deepEqual(children.get(1), [{ pid: 10, command: "node" }]);
});

test("a shell started by a launcher is looked through: idle when empty, its work when not", async () => {
  const listPanes = async () => panes([["cockpit-a-0001", "400", "0"]]);
  const idle = "    400     1 sh\n    401   400 bash\n";
  assert.deepEqual(await terminalActivity(["cockpit-a-0001"], { listPanes, listProcesses: async () => idle }), {});
  const busy = `${idle}    402   401 vim\n`;
  assert.deepEqual(await terminalActivity(["cockpit-a-0001"], { listPanes, listProcesses: async () => busy }), {
    "cockpit-a-0001": ["vim"],
  });
});

test("a terminal is busy when its pane's process has a child, and idle when it has none", async () => {
  const running = await terminalActivity(["cockpit-a-0001", "cockpit-b-0002"], {
    listPanes: async () =>
      panes([
        ["cockpit-a-0001", "200", "0"],
        ["cockpit-b-0002", "300", "0"],
      ]),
    listProcesses: async () => PS,
  });
  assert.deepEqual(running, { "cockpit-a-0001": ["sleep"] });
});

test("a session nobody asked about, and a dead pane, report nothing", async () => {
  const running = await terminalActivity(["cockpit-a-0001"], {
    listPanes: async () =>
      panes([
        ["cockpit-a-0001", "200", "1"],
        ["cockpit-other-0003", "200", "0"],
      ]),
    listProcesses: async () => PS,
  });
  assert.deepEqual(running, {});
});

/** The route, over a pane whose own process is this test's parent: the real `ps` finds this test under it. */
function activityRoute(guard = () => {}) {
  const name = "cockpit-a-0001";
  /** @type {any[]} */
  const sent = [];
  const api = createTerminalsApi({
    configPath: "",
    tmux: {
      list: async () => [],
      launch: async () => ({ name: "", label: "" }),
      kill: async () => {},
      exec: async () => ({ stdout: `${name}${LIST_SEPARATOR}${process.ppid}${LIST_SEPARATOR}0\n` }),
    },
    records: /** @type {any} */ ({ enabled: false }),
    claudeSessions: null,
    shellAccess: true,
    readJson: async (/** @type {any} */ req) => req.body,
    requireSameOriginJsonPost: guard,
    requireShellAccess: () => {},
    sendJson: (_res, _status, body) => sent.push(body),
  });
  const ask = (/** @type {unknown} */ names) =>
    api.activity(/** @type {any} */ ({ body: { names } }), /** @type {any} */ ({}));
  return { name, sent, ask };
}

test("the activity route names what runs in a terminal, read from the real process list", async () => {
  const { name, sent, ask } = activityRoute();
  await ask([name]);
  assert.ok(sent.at(-1).running[name].length > 0, "the pane's process has a child");
  await ask(["cockpit-other-0002"]);
  assert.deepEqual(sent.at(-1), { running: {} });
});

test("the activity route refuses bad names and a foreign page", async () => {
  const { name, ask } = activityRoute();
  for (const names of ["cockpit-a", ["../etc"], [7], Array(65).fill(name)])
    await assert.rejects(ask(names), /bad session name/);
  const refused = activityRoute(() => {
    throw new RequestError("refused", 403);
  });
  await assert.rejects(refused.ask([name]), (err) => err instanceof RequestError && err.status === 403);
});

test("every pane of a session counts", async () => {
  const running = await terminalActivity(["cockpit-a-0001"], {
    listPanes: async () =>
      panes([
        ["cockpit-a-0001", "300", "0"],
        ["cockpit-a-0001", "200", "0"],
      ]),
    listProcesses: async () => PS,
  });
  assert.deepEqual(running, { "cockpit-a-0001": ["sleep"] });
});
