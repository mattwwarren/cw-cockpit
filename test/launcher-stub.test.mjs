// Runs the generated app stub for real, in a child node process, against a fake `electron` module
// and a fake package root. The stub is the only code that runs on a Mac at first launch, so a
// parse check is not enough: these cover its failure paths and its hand-over to main.mjs.

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { installedElectronVersion, launcherProblem } from "../launcher-boot.mjs";
import { launchScript } from "../launcher-install.mjs";
import { useTempDir } from "./launcher-fixture.mjs";

const temp = useTempDir();

/**
 * @param {{ problem?: string, mainThrows?: boolean, withRoot?: boolean }} [opts]
 * @returns {{ run: () => { calls: string[][], mainLoaded: boolean, status: number | null }, root: string }}
 */
function stubCase({ problem, mainThrows = false, withRoot = true } = {}) {
  const base = temp.fresh();
  const root = join(base, "pkg");
  const log = join(base, "calls.jsonl");
  const loaded = join(base, "main-loaded");
  if (withRoot) {
    mkdirSync(root, { recursive: true });
    writeFileSync(
      join(root, "launcher-boot.mjs"),
      `export const launcherProblem = () => ${JSON.stringify(problem ?? null)};\n`,
    );
    writeFileSync(
      join(root, "main.mjs"),
      mainThrows
        ? 'throw new Error("main blew up");\n'
        : `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(loaded)}, "1");\n`,
    );
  }
  mkdirSync(join(base, "node_modules", "electron"), { recursive: true });
  writeFileSync(
    join(base, "node_modules", "electron", "index.js"),
    `const { appendFileSync } = require("node:fs");
const record = (...a) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(a) + "\\n");
module.exports = {
  app: { exit: (code) => record("exit", code) },
  dialog: { showErrorBox: (title, message) => record("dialog", title, message) },
};
`,
  );
  mkdirSync(join(base, "app"));
  writeFileSync(join(base, "app", "launch.cjs"), launchScript(root));
  return {
    root,
    run: () => {
      const r = spawnSync(process.execPath, [join(base, "app", "launch.cjs")], { encoding: "utf8", timeout: 20000 });
      const calls = existsSync(log)
        ? readFileSync(log, "utf8")
            .trim()
            .split("\n")
            .map((l) => JSON.parse(l))
        : [];
      return { calls, mainLoaded: existsSync(loaded), status: r.status };
    },
  };
}

test("stub: hands over to main.mjs when the boot check finds no problem", () => {
  const r = stubCase().run();
  assert.equal(r.mainLoaded, true);
  assert.deepEqual(r.calls, []);
});

test("stub: a problem from the boot check is shown in a dialog, the app exits, and main.mjs is not loaded", () => {
  const r = stubCase({ problem: "tmux not found" }).run();
  assert.deepEqual(r.calls, [
    ["dialog", "CW Cockpit can't start", "tmux not found"],
    ["exit", 1],
  ]);
  assert.equal(r.mainLoaded, false);
});

test("stub: a package that moved says to run the install command again, not a stack trace", () => {
  const c = stubCase({ withRoot: false });
  const r = c.run();
  assert.equal(r.calls[0]?.[0], "dialog");
  assert.match(r.calls[0]?.[2], /--install-launcher/);
  assert.ok(String(r.calls[0]?.[2]).includes(c.root));
  assert.deepEqual(r.calls[1], ["exit", 1]);
});

test("stub: an error thrown while loading the cockpit is shown in a dialog", () => {
  const r = stubCase({ mainThrows: true }).run();
  assert.equal(r.calls[0]?.[0], "dialog");
  assert.match(r.calls[0]?.[2], /main blew up/);
  assert.deepEqual(r.calls[1], ["exit", 1]);
});

const START = "__CW_COCKPIT_PATH_START__";
const END = "__CW_COCKPIT_PATH_END__";

/** @param {Partial<Parameters<typeof launcherProblem>[0]>} over */
const problem = (over) => {
  /** @type {string[]} */
  const order = [];
  const env = { PATH: "/usr/bin", SHELL: "/bin/zsh" };
  const result = launcherProblem({
    running: "45.0.0",
    installed: "45.0.0",
    // The real default wiring, on a pretend Mac, with a fake login shell. `interactive: true` is the
    // case force exists for: without `force: true` this would be left alone and PATH would not change.
    login: {
      env,
      platform: "darwin",
      interactive: true,
      run: () => {
        order.push("path");
        return { status: 0, stdout: `${START}/opt/homebrew/bin:/usr/bin${END}` };
      },
    },
    check: () => {
      order.push(`check(PATH=${env.PATH},LC_CTYPE=${env.LC_CTYPE})`);
      return [];
    },
    ...over,
  });
  return { result, order, env };
};

test("launcherProblem: forces the login PATH in before checking the environment, and is fine when all is well", () => {
  assert.deepEqual(problem({}), {
    result: null,
    order: ["path", "check(PATH=/opt/homebrew/bin:/usr/bin,LC_CTYPE=en_US.UTF-8)"],
    env: { PATH: "/opt/homebrew/bin:/usr/bin", SHELL: "/bin/zsh", LC_CTYPE: "en_US.UTF-8" },
  });
});

test("launcherProblem: a launch that already has a UTF-8 locale keeps it and never touches process.env", () => {
  const before = process.env.LC_CTYPE;
  const env = { PATH: "/usr/bin", LANG: "en_GB.UTF-8" };
  const run = () => ({ status: 0, stdout: `${START}/usr/bin${END}` });
  launcherProblem({
    running: "45.0.0",
    installed: "45.0.0",
    login: { env, platform: "darwin", interactive: true, run },
    check: () => [],
  });
  assert.equal(env.LC_CTYPE, undefined);
  assert.equal(process.env.LC_CTYPE, before);
});

test("installedElectronVersion: is the version of the electron package installed beside the cockpit", () => {
  const pkg = JSON.parse(readFileSync(new URL("../node_modules/electron/package.json", import.meta.url), "utf8"));
  assert.equal(installedElectronVersion(), pkg.version);
});

test("launcherProblem: a fatal environment finding is the message", () => {
  const r = problem({ check: () => [{ tool: "tmux", level: "fatal", message: "tmux not found" }] });
  assert.match(String(r.result), /tmux not found/);
});

test("launcherProblem: an app whose Electron differs from the package's asks for the install command", () => {
  const r = problem({ running: "45.0.0", installed: "46.1.0" });
  assert.match(String(r.result), /45\.0\.0.*46\.1\.0.*--install-launcher/);
});

test("launcherProblem: an unreadable installed version is not treated as skew", () => {
  assert.equal(problem({ installed: null }).result, null);
  assert.equal(problem({ running: undefined }).result, null);
});
