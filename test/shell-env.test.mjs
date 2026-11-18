import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  applyLaunchEnv,
  applyLoginPath,
  applyUtf8Locale,
  LOGIN_SHELL_TIMEOUT_MS,
  loginPathCommand,
  mergePaths,
  parseLoginPath,
  readLoginPath,
  startedFromTerminal,
} from "../shell-env.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();

const START = "__CW_COCKPIT_PATH_START__";
const END = "__CW_COCKPIT_PATH_END__";

/** @param {string} stdout @param {number | null} [status] */
const shell = (stdout, status = 0) => {
  /** @type {{ command: string, args: string[], timeout: number }[]} */
  const calls = [];
  return {
    calls,
    run: (/** @type {string} */ command, /** @type {string[]} */ args, /** @type {{ timeout: number }} */ o) => {
      calls.push({ command, args, timeout: o.timeout });
      return { status, stdout };
    },
  };
};

/** An executable that stands in for the login shell: it ignores -ilc and runs the command in sh. */
const fakeShell = (/** @type {string} */ body) => {
  const file = join(temp.fresh(), "fake-shell");
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

test("parseLoginPath: reads the PATH between the markers and ignores rc-file noise around them", () => {
  assert.equal(
    parseLoginPath(`Welcome back\n${START}/opt/homebrew/bin:/usr/bin${END}\nbye\n`),
    "/opt/homebrew/bin:/usr/bin",
  );
});

test("parseLoginPath: the last pair wins when an rc file echoes the markers itself", () => {
  assert.equal(parseLoginPath(`${START}/wrong${END}${START}/right${END}`), "/right");
});

test("parseLoginPath: no markers, reversed markers and an empty PATH are all null", () => {
  assert.equal(parseLoginPath("/usr/bin"), null);
  assert.equal(parseLoginPath(`${END}/usr/bin${START}`), null);
  assert.equal(parseLoginPath(`${START}  ${END}`), null);
});

test("mergePaths: the login shell's entries come first, then the rest, without repeats or empties", () => {
  assert.equal(mergePaths("/opt/homebrew/bin:/usr/bin", "/usr/bin:/bin::/usr/bin"), "/opt/homebrew/bin:/usr/bin:/bin");
  assert.equal(mergePaths("/a", undefined), "/a");
});

test("readLoginPath: starts an interactive login shell with the marker command and a 5s limit", () => {
  const { calls, run } = shell(`${START}/a${END}`);
  assert.equal(readLoginPath({ shell: "/bin/zsh", run }), "/a");
  assert.equal(calls[0]?.command, "/bin/zsh");
  assert.deepEqual(calls[0]?.args, ["-ilc", loginPathCommand()]);
  assert.equal(calls[0]?.timeout, 5000);
  assert.equal(LOGIN_SHELL_TIMEOUT_MS, 5000);
});

test("readLoginPath: output from a shell that was killed (no exit status) is not trusted", () => {
  assert.equal(readLoginPath({ shell: "/bin/zsh", run: shell(`${START}/partial${END}`, null).run }), null);
});

test("readLoginPath: a run that throws (no temp dir, say) leaves PATH alone instead of crashing the app", () => {
  const run = () => {
    throw new Error("ENOSPC");
  };
  assert.equal(readLoginPath({ shell: "/bin/zsh", run }), null);
});

// These run the real command through a real shell. The first version of loginPathCommand glued the
// end marker to $PATH, which the shell read as one variable name: it printed nothing, and every
// test above (which fakes the shell) still passed.
test("loginPathCommand: a real shell prints the PATH between the markers, and the parser reads it back", () => {
  const found = readLoginPath({ shell: fakeShell('exec /bin/sh -c "$2"') });
  assert.equal(found, process.env.PATH);
});

test("loginPathCommand: braces PATH, so the end marker cannot extend the variable name", () => {
  assert.ok(loginPathCommand().includes(`\${PATH}`));
});

test("readLoginPath: a background process an rc file started does not hold up the read", () => {
  const pidFile = join(temp.fresh(), "bg.pid");
  const shellFile = fakeShell(`sleep 30 &\necho $! > ${pidFile}\nexec /bin/sh -c "$2"`);
  const started = Date.now();
  try {
    assert.equal(readLoginPath({ shell: shellFile }), process.env.PATH);
    const took = Date.now() - started;
    assert.ok(took < 10000, `took ${took}ms; the read waited for the background process`);
  } finally {
    // The shell backgrounded a sleep: do not leave it running after the test.
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")));
    } catch {
      // already gone
    }
  }
});

test("readLoginPath: the argument order is -ilc (interactive, login, command)", () => {
  const strict = fakeShell('[ "$1" = "-ilc" ] || exit 2\nexec /bin/sh -c "$2"');
  assert.equal(readLoginPath({ shell: strict }), process.env.PATH);
});

test("readLoginPath: a shell that hangs is killed at the timeout and gives null, quickly", () => {
  const started = Date.now();
  assert.equal(readLoginPath({ shell: fakeShell("sleep 60"), timeout: 300 }), null);
  assert.ok(Date.now() - started < 10000, "the hung shell was not killed at the timeout");
});

test("startedFromTerminal: stdin or stdout being a terminal counts; neither does not", () => {
  assert.equal(startedFromTerminal([{ isTTY: true }, {}]), true);
  assert.equal(startedFromTerminal([{}, { isTTY: true }]), true);
  assert.equal(startedFromTerminal([{}, {}]), false);
  assert.equal(startedFromTerminal([{ isTTY: false }, { isTTY: false }]), false);
});

test("readLoginPath: a failing shell, or a SHELL that is not an absolute path, gives null without running anything", () => {
  assert.equal(readLoginPath({ shell: "/bin/zsh", run: shell("", 1).run }), null);
  const { calls, run } = shell(`${START}/a${END}`);
  assert.equal(readLoginPath({ shell: "zsh", run }), null);
  assert.equal(calls.length, 0);
});

test("applyLoginPath: macOS launched without a terminal merges the login PATH into env", () => {
  const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/bash" };
  const { calls, run } = shell(`${START}/opt/homebrew/bin:/usr/bin${END}`);
  assert.equal(applyLoginPath({ env, platform: "darwin", interactive: false, run }), true);
  assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin:/bin");
  assert.equal(calls[0]?.command, "/bin/bash");
});

test("applyLoginPath: uses /bin/zsh when SHELL is unset", () => {
  const { calls, run } = shell(`${START}/a${END}`);
  applyLoginPath({ env: { PATH: "/usr/bin" }, platform: "darwin", interactive: false, run });
  assert.equal(calls[0]?.command, "/bin/zsh");
});

test("applyLoginPath: a terminal launch is left alone unless forced", () => {
  const env = { PATH: "/usr/bin", SHELL: "/bin/zsh" };
  const { calls, run } = shell(`${START}/opt/bin${END}`);
  assert.equal(applyLoginPath({ env, platform: "darwin", interactive: true, run }), false);
  assert.equal(calls.length, 0);
  assert.equal(applyLoginPath({ env, platform: "darwin", interactive: true, force: true, run }), true);
  assert.equal(env.PATH, "/opt/bin:/usr/bin");
});

test("applyLoginPath: other platforms never start a shell", () => {
  const { calls, run } = shell(`${START}/a${END}`);
  assert.equal(applyLoginPath({ env: { PATH: "/usr/bin" }, platform: "linux", interactive: false, run }), false);
  assert.equal(calls.length, 0);
});

test("applyLoginPath: an unreadable login PATH, or one that adds nothing, leaves PATH as it was", () => {
  const env = { PATH: "/usr/bin", SHELL: "/bin/zsh" };
  assert.equal(applyLoginPath({ env, platform: "darwin", interactive: false, run: shell("", 1).run }), false);
  assert.equal(
    applyLoginPath({ env, platform: "darwin", interactive: false, run: shell(`${START}/usr/bin${END}`).run }),
    false,
  );
  assert.equal(env.PATH, "/usr/bin");
});

test("applyUtf8Locale: a macOS launcher environment with no UTF-8 locale gets a UTF-8 LC_CTYPE", () => {
  for (const env of [{ PATH: "/usr/bin" }, { LANG: "C" }, { LANG: "de_DE.ISO-8859-1" }, { LC_CTYPE: "C" }]) {
    const label = JSON.stringify(env);
    assert.equal(applyUtf8Locale({ env, platform: "darwin" }), true, label);
    assert.equal(env.LC_CTYPE, "en_US.UTF-8", label);
  }
});

test("applyUtf8Locale: LC_CTYPE=C is replaced even when LANG is UTF-8, since LC_CTYPE wins", () => {
  const env = { LANG: "en_US.UTF-8", LC_CTYPE: "C" };
  assert.equal(applyUtf8Locale({ env, platform: "darwin" }), true);
  assert.equal(env.LC_CTYPE, "en_US.UTF-8");
});

test("applyUtf8Locale: an existing UTF-8 choice, or any LC_ALL, is left alone", () => {
  const cases = [
    { LANG: "en_GB.UTF-8" },
    { LANG: "de_DE.utf8" },
    { LC_CTYPE: "UTF-8" },
    { LC_CTYPE: "UTF-8", LANG: "C" },
    { LC_ALL: "C" },
    { LC_ALL: "en_US.UTF-8" },
  ];
  for (const env of cases) {
    const before = { ...env };
    assert.equal(applyUtf8Locale({ env, platform: "darwin" }), false, JSON.stringify(env));
    assert.deepEqual(env, before);
  }
});

test("applyUtf8Locale: other platforms are left alone (a locale name may not be installed there)", () => {
  const env = { LANG: "C" };
  assert.equal(applyUtf8Locale({ env, platform: "linux" }), false);
  assert.deepEqual(env, { LANG: "C" });
});

test("applyLaunchEnv: merges the login PATH and sets the locale in the env it was given", () => {
  const env = { PATH: "/usr/bin:/bin", SHELL: "/bin/bash" };
  const { run } = shell(`${START}/opt/homebrew/bin:/usr/bin${END}`);
  assert.equal(applyLaunchEnv({ env, platform: "darwin", interactive: false, run }), true);
  assert.equal(env.PATH, "/opt/homebrew/bin:/usr/bin:/bin");
  assert.equal(env.LC_CTYPE, "en_US.UTF-8");
});
