import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  CONFIG_KEYS,
  createTmux,
  LIST_SEPARATOR,
  listDir,
  loadConfig,
  normalizeConfig,
  RequestError,
  resolveInRoot,
  SESSION_RE,
  slugOf,
} from "../launcher.mjs";

const HOME = "/home/someone";

// ---- config ----

test("config: defaults are claude, codex, opencode, terminal; root is ~/workspace", () => {
  const c = normalizeConfig(undefined, { home: HOME });
  assert.deepEqual(
    c.launchers.map((l) => l.id),
    ["claude", "codex", "opencode", "terminal"],
  );
  assert.equal(c.default, "claude");
  assert.equal(c.root, `${HOME}/workspace`);
  assert.deepEqual(c.warnings, []);
  assert.equal(c.launchers.find((l) => l.id === "terminal").command, null);
});

test("config: ~ expands, relative roots fall back with a warning", () => {
  assert.equal(normalizeConfig({ root: "~/code" }, { home: HOME }).root, `${HOME}/code`);
  assert.equal(normalizeConfig({ root: "/srv/w" }, { home: HOME }).root, "/srv/w");
  const rel = normalizeConfig({ root: "code" }, { home: HOME });
  assert.equal(rel.root, `${HOME}/workspace`);
  assert.match(rel.warnings.join(), /root must be absolute/);
});

test("config: commands are argv arrays; shell strings, empty arrays and non-strings are refused", () => {
  const c = normalizeConfig(
    {
      launchers: [
        { id: "ok", command: ["claude", "--permission-mode", "auto"] },
        { id: "shell", command: null },
        { id: "str", command: "claude --foo; rm -rf ~" },
        { id: "empty", command: [] },
        { id: "mixed", command: ["claude", 3] },
        { id: "blank", command: [""] },
      ],
    },
    { home: HOME },
  );
  assert.deepEqual(
    c.launchers.map((l) => l.id),
    ["ok", "shell"],
  );
  assert.match(c.warnings.join("\n"), /never a shell string/);
  assert.equal(c.warnings.length, 4);
});

test("config: bad ids, duplicates, non-objects are skipped; all-invalid falls back to defaults", () => {
  const c = normalizeConfig(
    { launchers: [{ id: "Bad Id", command: null }, { id: "a", command: null }, { id: "a", command: null }, 7] },
    { home: HOME },
  );
  assert.deepEqual(
    c.launchers.map((l) => l.id),
    ["a"],
  );
  assert.equal(c.warnings.length, 3);
  const none = normalizeConfig({ launchers: [{ id: "x", command: "nope" }] }, { home: HOME });
  assert.deepEqual(
    none.launchers.map((l) => l.id),
    ["claude", "codex", "opencode", "terminal"],
  );
  assert.match(none.warnings.join("\n"), /no valid launchers/);
});

test("config: default must name a configured launcher", () => {
  const ok = normalizeConfig({
    launchers: [
      { id: "a", command: null },
      { id: "b", command: null },
    ],
    default: "b",
  });
  assert.equal(ok.default, "b");
  const bad = normalizeConfig({ launchers: [{ id: "a", command: null }], default: "zzz" });
  assert.equal(bad.default, "a");
  assert.match(bad.warnings.join(), /not a configured launcher/);
});

test("config: env keeps valid string pairs only", () => {
  const c = normalizeConfig({ launchers: [{ id: "a", command: null, env: { GOOD: "1", "bad name": "x", NUM: 3 } }] });
  assert.deepEqual(c.launchers[0].env, { GOOD: "1" });
  assert.equal(c.warnings.length, 2);
});

test("config: missing file is defaults with no warnings; bad JSON is defaults with a warning", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-cfg-"));
  try {
    const missing = await loadConfig(join(dir, "nope.json"), { home: HOME });
    assert.equal(missing.source, "defaults");
    assert.deepEqual(missing.warnings, []);
    writeFileSync(join(dir, "bad.json"), "{ not json");
    const bad = await loadConfig(join(dir, "bad.json"), { home: HOME });
    assert.equal(bad.source, "defaults");
    assert.match(bad.warnings[0], /not valid JSON/);
    writeFileSync(join(dir, "good.json"), JSON.stringify({ default: "terminal" }));
    const good = await loadConfig(join(dir, "good.json"), { home: HOME });
    assert.equal(good.default, "terminal");
    assert.equal(good.source, join(dir, "good.json"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- tree + path safety (real filesystem) ----

let tmp;
let root;
let outside;
before(() => {
  tmp = mkdtempSync(join(tmpdir(), "cockpit-tree-"));
  root = join(tmp, "ws");
  outside = join(tmp, "outside");
  mkdirSync(join(root, "Alpha", "src"), { recursive: true });
  mkdirSync(join(root, "beta", ".git"), { recursive: true });
  mkdirSync(join(root, "gamma", "deep", "deeper"), { recursive: true });
  mkdirSync(join(root, ".hidden"));
  mkdirSync(join(root, "node_modules"));
  mkdirSync(join(root, "semi;colon"));
  mkdirSync(join(root, "wt"));
  writeFileSync(join(root, "wt", ".git"), "gitdir: /elsewhere"); // a worktree: .git is a file
  writeFileSync(join(root, "file.txt"), "x");
  mkdirSync(outside);
  symlinkSync(outside, join(root, "evil")); // symlink that leaves the root
});
after(() => rmSync(tmp, { recursive: true, force: true }));

test("tree: dirs only, sorted case-insensitively, hides dot dirs, node_modules, symlinks and ';' names", async () => {
  const { entries } = await listDir(root);
  assert.deepEqual(
    entries.map((e) => e.name),
    ["Alpha", "beta", "gamma", "wt"],
  );
});

test("tree: marks git repos (dir or worktree file) and whether a dir has subdirs", async () => {
  const { entries } = await listDir(root);
  const by = Object.fromEntries(entries.map((e) => [e.name, e]));
  assert.equal(by.beta.git, true);
  assert.equal(by.wt.git, true);
  assert.equal(by.Alpha.git, false);
  assert.equal(by.Alpha.children, true); // has src/
  assert.equal(by.beta.children, false); // only .git, which is hidden
  assert.equal(by.gamma.children, true);
});

test("tree: lists a subdirectory with root-relative paths", async () => {
  const sub = await listDir(root, "gamma");
  assert.equal(sub.path, "gamma");
  assert.deepEqual(
    sub.entries.map((e) => e.path),
    ["gamma/deep"],
  );
  const deeper = await listDir(root, "gamma/deep/");
  assert.deepEqual(
    deeper.entries.map((e) => e.path),
    ["gamma/deep/deeper"],
  );
});

test("path safety: '..', absolute paths, symlink escapes, files and bad characters are refused", async () => {
  const refused = async (rel, status) => {
    await assert.rejects(resolveInRoot(root, rel), (err) => {
      assert.ok(err instanceof RequestError, `expected RequestError for ${JSON.stringify(rel)}`);
      assert.equal(err.status, status, `${JSON.stringify(rel)} -> ${err.status}`);
      return true;
    });
  };
  await refused("..", 403);
  await refused("gamma/../..", 403);
  await refused("a/../b", 403);
  await refused("/etc", 400);
  await refused("evil", 403); // symlink to outside the root
  await refused("evil/x", 404);
  await refused("file.txt", 400);
  await refused("missing", 404);
  await refused("semi;colon", 400);
  await refused("a\u0000b", 400);
  await refused("a\nb", 400);
  // Deliberately the wrong type, to exercise the runtime guard (JSON.parse yields an untyped value).
  await assert.rejects(resolveInRoot(root, JSON.parse("42")), RequestError);
});

test("path safety: normalises harmless input and resolves inside the root", async () => {
  const r = await resolveInRoot(root, "gamma//deep/./");
  assert.equal(r.rel, "gamma/deep");
  assert.ok(r.abs.startsWith(r.realRoot));
  assert.equal((await resolveInRoot(root, "")).rel, "");
});

test("a missing root is a clear 404, not a crash", async () => {
  await assert.rejects(
    resolveInRoot(join(tmp, "nope"), ""),
    (err) => err instanceof RequestError && err.status === 404,
  );
});

// ---- tmux argument building (fake runner; real tmux is in the integration test) ----

const fakeTmux = (impl) => {
  const calls = [];
  const run = async (file, args) => {
    calls.push([file, ...args]);
    return impl ? impl(args) : { stdout: "", stderr: "" };
  };
  return { calls, tmux: createTmux({ socket: "t-sock", conf: "/c/tmux.conf", run }) };
};

test("slugOf: lowercase, safe, bounded, never empty", () => {
  assert.equal(slugOf("My Repo.v2"), "my-repo-v2");
  assert.equal(slugOf("日本語"), "term");
  assert.ok(slugOf("x".repeat(100)).length <= 24);
});

test("tmux.launch: a UTF-8 LC_CTYPE in the app's environment is named for the new session", async () => {
  const saved = process.env.LC_CTYPE;
  process.env.LC_CTYPE = "en_US.UTF-8";
  try {
    const { calls, tmux } = fakeTmux();
    await tmux.launch({ cwd: "/w/x", launcher: { id: "t", label: "T", command: null } });
    const args = calls[0] ?? [];
    assert.equal(args[args.indexOf("LC_CTYPE=en_US.UTF-8") - 1], "-e");
    delete process.env.LC_CTYPE;
    const { calls: bare, tmux: other } = fakeTmux();
    await other.launch({ cwd: "/w/x", launcher: { id: "t", label: "T", command: null } });
    assert.ok(!(bare[0] ?? []).some((a) => String(a).startsWith("LC_CTYPE=")));
  } finally {
    if (saved === undefined) delete process.env.LC_CTYPE;
    else process.env.LC_CTYPE = saved;
  }
});

test("tmux.launch: command argv stays intact and returns to a login shell", async () => {
  const { calls, tmux } = fakeTmux();
  const out = await tmux.launch({
    cwd: "/w/My Repo",
    launcher: { id: "claude", label: "Claude", command: ["claude", "--permission-mode", "auto"], env: { FOO: "1" } },
  });
  assert.match(out.name, SESSION_RE);
  assert.equal(out.label, "Claude · My Repo");
  const [file, ...args] = calls[0];
  assert.equal(file, "tmux");
  assert.deepEqual(args.slice(0, 5), ["-u", "-L", "t-sock", "-f", "/c/tmux.conf"]);
  const after = args.slice(5); // past the [-u, -L, sock, -f, conf] base
  assert.equal(after[0], "new-session");
  assert.equal(after[after.indexOf("-c") + 1], "/w/My Repo");
  assert.ok(after.includes("COLORTERM=truecolor") && after.includes("FOO=1"));
  const dd = after.indexOf("--");
  const command = after.slice(dd + 1);
  assert.deepEqual(command.slice(0, 2), ["/bin/sh", "-c"]);
  assert.match(command[2], /login_shell=\$1; shift; trap ":" INT; "\$@"/);
  assert.equal(command[3], "cockpit-terminal");
  assert.equal(command[4], process.env.SHELL || "/bin/sh");
  assert.deepEqual(command.slice(5), ["claude", "--permission-mode", "auto"]);
  // metadata is set in separate invocations, never chained as tmux commands
  assert.ok(calls.slice(1).every((c) => c.includes("set-option")));
  assert.ok(calls.slice(1).every((c) => !c.includes(";")));
});

test("tmux.launch: a null command runs the login shell (no `--`, no command)", async () => {
  const { calls, tmux } = fakeTmux();
  await tmux.launch({ cwd: "/w/x", launcher: { id: "terminal", label: "Terminal", command: null, env: {} } });
  assert.ok(!calls[0].includes("--"));
});

test("tmux.launch: set-option targets the pane form `=name:` (plain `=name` does not resolve there)", async () => {
  const { calls, tmux } = fakeTmux();
  await tmux.launch({ cwd: "/w/x", launcher: { id: "a", label: "A", command: null, env: {} } });
  const sets = calls.filter((c) => c.includes("set-option"));
  assert.equal(sets.length, 4);
  for (const c of sets) assert.match(c[c.indexOf("-t") + 1], /^=cockpit-x-[0-9a-f]{4}:$/);
});

test("tmux server purpose survives listing and ordinary sessions remain terminals", async () => {
  const { calls, tmux } = fakeTmux(() => ({
    stdout: [
      ["cockpit-a-1234", "dev", "Dev", "/w", "0", "1", "node", "server"].join(LIST_SEPARATOR),
      ["cockpit-b-5678", "claude", "Claude", "/w", "0", "1", "claude", ""].join(LIST_SEPARATOR),
    ].join("\n"),
    stderr: "",
  }));
  await tmux.launch({
    cwd: "/w/x",
    launcher: { id: "dev", label: "Dev", command: ["node", "server.js"] },
    purpose: "server",
  });
  assert.ok(calls.some((c) => c.includes("@cockpit_purpose") && c.at(-1) === "server"));
  assert.deepEqual(
    (await tmux.list()).map((s) => s.purpose),
    ["server", "terminal"],
  );
});

test("tmux.launch: a failure while the session is still alive surfaces the real error", async () => {
  const { tmux } = fakeTmux((args) => {
    if (args.includes("set-option")) throw Object.assign(new Error("boom"), { stderr: "some real tmux error" });
    return { stdout: "", stderr: "" }; // has-session succeeds: the session exists
  });
  await assert.rejects(
    tmux.launch({ cwd: "/w/x", launcher: { id: "a", label: "A", command: ["x"], env: {} } }),
    (err) =>
      !(err instanceof RequestError) &&
      typeof err === "object" &&
      err !== null &&
      "stderr" in err &&
      err.stderr === "some real tmux error",
  );
});

test("tmux.launch: a command that exits immediately still leaves the wrapper shell", async () => {
  const { calls, tmux } = fakeTmux((args) => {
    assert.ok(!args.includes("has-session"));
    return { stdout: "", stderr: "" };
  });
  await tmux.launch({ cwd: "/w/x", launcher: { id: "a", label: "A", command: ["nope"], env: {} } });
  const args = calls[0];
  assert.deepEqual(args.slice(args.indexOf("--") + 1).slice(5), ["nope"]);
});

test("the list separator is printable: tmux 3.4 renders control characters as literal \\037", () => {
  for (const ch of LIST_SEPARATOR) {
    assert.ok(
      ch.codePointAt(0) >= 0x20 && ch.codePointAt(0) !== 0x7f,
      `control character U+${ch.codePointAt(0).toString(16)}`,
    );
  }
  assert.ok(LIST_SEPARATOR.length > 0);
});

test("tmux.list: parses sessions, skips foreign names, treats 'no server' as empty", async () => {
  const row = (...f) => f.join(LIST_SEPARATOR);
  const { tmux } = fakeTmux(() => ({
    stdout: [
      row("cockpit-repo-ab12", "claude", "Claude · repo", "/w/repo", "1", "1700000000", "claude"),
      row("someone-elses", "", "", "", "0", "1", "zsh"),
      row("cockpit-x-0000", "terminal", "", "/w/x", "0", "1700000100", "zsh"),
    ].join("\n"),
    stderr: "",
  }));
  const list = await tmux.list();
  assert.deepEqual(
    list.map((s) => s.name),
    ["cockpit-repo-ab12", "cockpit-x-0000"],
  );
  assert.equal(list[0].attached, 1);
  assert.equal(list[0].created, 1700000000000);
  assert.equal(list[1].label, "cockpit-x-0000"); // falls back to the name

  const none = fakeTmux(() => {
    throw Object.assign(new Error("failed"), { stderr: "no server running on /tmp/tmux-1000/t-sock" });
  });
  assert.deepEqual(await none.tmux.list(), []);
});

test("tmux.kill: validates the name before running anything", async () => {
  const { calls, tmux } = fakeTmux();
  for (const bad of ["", "x", "cockpit-../x", "cockpit-A", "cockpit-a; kill-server", "=cockpit-a"]) {
    await assert.rejects(tmux.kill(bad), RequestError, JSON.stringify(bad));
  }
  assert.equal(calls.length, 0);
  await tmux.kill("cockpit-ok-1234");
  assert.deepEqual(calls[0].slice(-3), ["kill-session", "-t", "=cockpit-ok-1234"]);
});

test("createTmux refuses a socket name that could escape the socket directory", () => {
  assert.throws(() => createTmux({ socket: "../evil", conf: "/c" }));
  assert.throws(() => createTmux({ socket: "a b", conf: "/c" }));
});

test("a single-element command stays one argv value inside the fixed terminal wrapper", async () => {
  const { calls, tmux } = fakeTmux();
  await tmux.launch({ cwd: "/w/x", launcher: { id: "a", label: "A", command: ["claude"], env: {} } });
  const args = calls[0].slice(calls[0].indexOf("--") + 1);
  assert.deepEqual(args.slice(5), ["claude"]);
  assert.match(args[2], /"\$@"/);
});

test("config key lists: every key normalizeConfig reads is in CONFIG_KEYS, and vice versa", () => {
  // The editor rejects keys not in these lists (the loader ignores them, which is how a typo
  // silently drops every preset). If the loader starts reading a new key this fails, instead
  // of the editor rejecting valid configs.
  const src = readFileSync(new URL("../launcher.mjs", import.meta.url), "utf8");
  const fn = src.slice(src.indexOf("export function normalizeConfig"), src.indexOf("export async function loadConfig"));
  const reads = (re) => [...new Set([...fn.matchAll(re)].map((m) => m[1]))].sort();
  assert.deepEqual(reads(/\bcfg\.(\w+)/g), [...CONFIG_KEYS.top].sort());
  assert.deepEqual(reads(/\bl\.(\w+)/g), [...CONFIG_KEYS.launcher].sort());
});

test("tmux clients never inherit TMUX or TMUX_PANE (the cockpit may be started from a cockpit terminal)", async () => {
  const seen = [];
  const run = async (_file, _args, opts) => {
    seen.push(opts?.env);
    return { stdout: "", stderr: "" };
  };
  const tmux = createTmux({ socket: "t-sock", conf: "/c/tmux.conf", run });
  const saved = { TMUX: process.env.TMUX, TMUX_PANE: process.env.TMUX_PANE };
  process.env.TMUX = "/tmp/fake-tmux-socket,1,0";
  process.env.TMUX_PANE = "%0";
  try {
    await tmux.kill("cockpit-x");
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.ok(seen.length > 0);
  for (const env of seen) {
    assert.ok(env, "the runner gets an explicit env");
    assert.equal(env.TMUX, undefined);
    assert.equal(env.TMUX_PANE, undefined);
    assert.equal(env.PATH, process.env.PATH, "the rest of the environment is kept");
  }
});
