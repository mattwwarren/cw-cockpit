import assert from "node:assert/strict";
import { basename } from "node:path";
import { test } from "node:test";
import { LIST_SEPARATOR, RequestError } from "../launcher.mjs";
import { listProcesses, parseProcesses, shellWork, terminalActivity } from "../terminal-activity.mjs";
import { createTerminalsApi } from "../terminals-api.mjs";

/** `ps -axo pid=,ppid=,tty=,args=` text from rows of [pid, ppid, args, tty?] (padded as procps pads them). */
const table = (/** @type {(string | number)[][]} */ rows) =>
  rows
    .map(
      ([pid, ppid, args, tty = "pts/3"]) =>
        `${String(pid).padStart(7)} ${String(ppid).padStart(7)} ${String(tty).padEnd(8)} ${args}`,
    )
    .join("\n");
const panes = (/** @type {(string | number)[][]} */ rows) => rows.map((r) => r.join(LIST_SEPARATOR)).join("\n");
const PS = table([
  [100, 1, "tmux -u -L cockpit-test new-session"],
  [200, 100, "-bash"],
  [201, 200, "sleep 300"],
  [202, 201, "child-of-sleep"],
  [300, 100, "-zsh"],
]);
const activityOf = (/** @type {(string | number)[][]} */ paneRows, /** @type {string} */ ps) =>
  terminalActivity(
    paneRows.map(([name]) => String(name)),
    { listPanes: async () => panes(paneRows), listProcesses: async () => ps },
  );

test("parseProcesses names each process by the file name of its argv[0]", () => {
  // Rows captured from `ps -axo pid=,ppid=,tty=,args=` on Linux (procps): a kernel thread, a login shell.
  const procs = parseProcesses(
    "      1       0 ?        /usr/lib/systemd/systemd --switched-root --system --deserialize=59\n" +
      "      2       0 ?        [kthreadd]\n 111780   29973 pts/34   -bash\n\n",
  );
  assert.deepEqual(procs.get(1), {
    pid: 1,
    parent: 0,
    tty: "?",
    command: "systemd",
    args: "/usr/lib/systemd/systemd --switched-root --system --deserialize=59",
  });
  assert.equal(procs.get(2)?.command, "[kthreadd]");
  assert.deepEqual(procs.get(111780), { pid: 111780, parent: 29973, tty: "pts/34", command: "bash", args: "-bash" });
});

test("a program path with spaces in it is named by the longest prefix that is a file", () => {
  const files = new Set(["/Users/A B/.nvm/bin/node"]);
  const procs = parseProcesses(
    "    10     1 pts/34   /Users/A B/.nvm/bin/node server.mjs --port 1\n    11     1 pts/34   /no such/thing x\n",
    (path) => files.has(path),
  );
  assert.equal(procs.get(10)?.command, "node");
  assert.equal(procs.get(11)?.command, "no", "nothing on disk: the first word, as ps prints it");
});

test("shellWork tells a bare interactive shell from one running a script or a command", () => {
  const shell = (/** @type {string} */ args) => ({ pid: 1, parent: 0, tty: "pts/3", command: "bash", args });
  const idle = ["bash", "-bash", "bash -l", "bash -i --login", "bash --rcfile x.rc", "bash -o vi", "bash --"];
  idle.push("bash -O extglob", "bash +O globstar", "bash --init-file f", "bash -x", "bash -C", "bash -o vi -o emacs");
  for (const args of idle) assert.equal(shellWork(shell(args)), null, args);
  assert.equal(shellWork(shell("bash ./scripts/build.sh --fast")), "bash build.sh");
  assert.equal(shellWork(shell("bash -O extglob -x build.sh")), "bash build.sh");
  assert.equal(shellWork(shell("bash -c sleep 9")), "bash -c");
  assert.equal(shellWork(shell("bash -lc make")), "bash -c");
  assert.equal(shellWork(shell("bash -- run.sh")), "bash run.sh");
});

test("under a shell, a child is work and an idle shell is not", async () => {
  assert.deepEqual(
    await activityOf(
      [
        ["cockpit-a-0001", 200, 0],
        ["cockpit-b-0002", 300, 0],
      ],
      PS,
    ),
    { "cockpit-a-0001": ["sleep"] },
  );
});

test("a bare shell started by a launcher is looked through, at any depth", async () => {
  const idle = [
    [400, 1, "sh -c wrapper sh /bin/bash bash"],
    [401, 400, "bash"],
    [402, 401, "-zsh"],
  ];
  assert.deepEqual(await activityOf([["cockpit-a-0001", 400, 0]], table(idle)), {});
  assert.deepEqual(await activityOf([["cockpit-a-0001", 400, 0]], table([...idle, [403, 402, "vim x"]])), {
    "cockpit-a-0001": ["vim"],
  });
});

test("a shell running a script is work, even with no child of its own", async () => {
  const ps = table([
    [500, 1, "-bash"],
    [501, 500, "bash long-job.sh"],
  ]);
  assert.deepEqual(await activityOf([["cockpit-a-0001", 500, 0]], ps), { "cockpit-a-0001": ["bash long-job.sh"] });
});

test("a subshell the shell forked (`( ... ) &`) is work, even on builtins alone", async () => {
  const ps = table([
    [700, 1, "-bash"],
    [701, 700, "-bash"],
  ]);
  assert.deepEqual(await activityOf([["cockpit-a-0001", 700, 0]], ps), { "cockpit-a-0001": ["bash subshell"] });
});

test("a fork on a terminal of its own (an async prompt's zpty worker) is a helper, not work", async () => {
  const ps = table([
    [710, 1, "-zsh", "pts/3"],
    [711, 710, "-zsh", "pts/9"],
  ]);
  assert.deepEqual(await activityOf([["cockpit-a-0001", 710, 0]], ps), {});
});

test("a login shell beyond the common few is a shell, not work", async () => {
  assert.deepEqual(await activityOf([["cockpit-a-0001", 800, 0]], table([[800, 1, "-mksh"]])), {});
});

test("a pane whose own process is not a shell (`exec vim`) is that program at work", async () => {
  const ps = table([[600, 1, "vim notes.md"]]);
  assert.deepEqual(await activityOf([["cockpit-a-0001", 600, 0]], ps), { "cockpit-a-0001": ["vim"] });
});

test("a session nobody asked about, and a dead pane, report nothing; every pane of a session counts", async () => {
  const running = await terminalActivity(["cockpit-a-0001"], {
    listPanes: async () =>
      panes([
        ["cockpit-a-0001", 200, 1],
        ["cockpit-other-0003", 200, 0],
      ]),
    listProcesses: async () => PS,
  });
  assert.deepEqual(running, {});
  const both = await activityOf(
    [
      ["cockpit-a-0001", 300, 0],
      ["cockpit-a-0001", 200, 0],
    ],
    PS,
  );
  assert.deepEqual(both, { "cockpit-a-0001": ["sleep"] });
});

test("a live pane whose process cannot be found, or a source that fails, is an error: the page asks", async () => {
  // 999: the pane's process exited between tmux's answer and ps's.
  for (const pid of ["", "0", "x", "999"])
    await assert.rejects(activityOf([["cockpit-a-0001", pid, 0]], PS), /the process of cockpit-a-0001 was not found/);
  const noServer = {
    listPanes: async () => Promise.reject(new Error("no server running")),
    listProcesses: async () => PS,
  };
  await assert.rejects(terminalActivity(["cockpit-a-0001"], noServer), /no server running/);
});

test("listProcesses reads this machine's process table", async () => {
  // Linux's comm for node is "MainThread"; argv[0] still names the program as it was started.
  const procs = parseProcesses(await listProcesses());
  assert.equal(procs.get(process.pid)?.command, basename(process.argv0));
  assert.equal(procs.get(process.pid)?.parent, process.ppid);
});

/** The route over fixed tmux and ps answers. */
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
      listPanes: async (format) => {
        assert.match(format, /pane_pid/);
        return panes([[name, 200, 0]]);
      },
    },
    records: /** @type {any} */ ({ enabled: false }),
    claudeSessions: null,
    shellAccess: () => true,
    claudeAttach: () => true,
    recording: true,
    readJson: async (/** @type {any} */ req) => req.body,
    requireSameOriginJsonPost: guard,
    requireShellAccess: () => {},
    sendJson: (_res, status, body) => sent.push({ status, body }),
    listProcesses: async () => PS,
  });
  const ask = (/** @type {unknown} */ names) =>
    api.action("/api/terminals/activity")(/** @type {any} */ ({ body: { names } }), /** @type {any} */ ({}));
  return { api, name, sent, ask };
}

test("the activity route names what runs in each asked-for terminal", async () => {
  const { name, sent, ask } = activityRoute();
  await ask([name]);
  assert.deepEqual(sent.at(-1), { status: 200, body: { running: { [name]: ["sleep"] } } });
  await ask(["cockpit-other-0002"]);
  assert.deepEqual(sent.at(-1).body, { running: {} });
});

test("the activity route refuses bad names and a foreign page; an unknown terminals path is a 404", async () => {
  const { api, name, sent, ask } = activityRoute();
  for (const names of ["cockpit-a", ["../etc"], [7], Array(65).fill(name)])
    await assert.rejects(ask(names), /bad session name/);
  const refused = activityRoute(() => {
    throw new RequestError("refused", 403);
  });
  await assert.rejects(refused.ask([name]), (err) => err instanceof RequestError && err.status === 403);
  await api.action("/api/terminals/nope")(/** @type {any} */ ({}), /** @type {any} */ ({}));
  assert.deepEqual(sent.at(-1), { status: 404, body: { error: "not found" } });
});
