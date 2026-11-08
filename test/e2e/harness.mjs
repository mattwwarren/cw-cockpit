// Hermetic end-to-end harness: drives the real Electron app on a private Xvfb + window manager,
// with its own tmux server, config files and Electron storage. Nothing here touches the operator's
// display, tmux server (-L cw-cockpit), ~/.config/cw-cockpit or saved layout.
//
//   const c = await launchCockpit({ workspaceDirs: ["alpha"] });
//   await c.page.locator("#treelist .noderow").first().waitFor();
//   await c.shot("tree");           // test-results/<test-file>/tree.png
//   await c.close();
//
// Every resource is registered the moment it exists and released on any failure path, on close(),
// and (synchronously) when the test process exits or is sent SIGINT/SIGTERM, so a crashed or
// interrupted run leaks no Xvfb, window manager, Electron, tmux server (socket included) or temp dir.

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { accessSync, constants, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RESULTS_DIR = join(REPO_ROOT, "test-results");
const STEP_TIMEOUT_MS = 20_000;
const LOG_TAIL_LINES = 40;
const WM_READY_TIMEOUT_MS = 10_000;
// Inherited variables that would point the app at the operator's own session, storage or tooling.
const DROPPED_ENV =
  /^(COCKPIT_|ELECTRON_)|^(NODE_OPTIONS|DBUS_SESSION_BUS_ADDRESS|XAUTHORITY|WAYLAND_DISPLAY|TMUX|TMUX_PANE)$/;

const NO_XVFB = "e2e needs Xvfb: install xorg-x11-server-Xvfb (Fedora/openSUSE) or xvfb (Debian/Ubuntu)";
const NO_WM = "e2e needs a window manager: install icewm (or openbox)";

/** @param {string} name */
function onPath(name) {
  return (process.env.PATH ?? "")
    .split(delimiter)
    .filter(Boolean)
    .some((dir) => {
      try {
        accessSync(join(dir, name), constants.X_OK);
        return true;
      } catch {
        return false;
      }
    });
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Everything a launch has acquired, released in reverse order. Each release tolerates the
 * resource already being gone, so cleanup is safe to call from every failure path and twice.
 * @returns {{add: (label: string, release: () => void | Promise<void>) => void, run: () => Promise<string[]>}}
 */
function cleanupStack() {
  /** @type {{label: string, release: () => void | Promise<void>}[]} */
  const items = [];
  return {
    add: (label, release) => void items.push({ label, release }),
    async run() {
      const failures = [];
      while (items.length > 0) {
        const item = /** @type {{label: string, release: () => void | Promise<void>}} */ (items.pop());
        try {
          await item.release();
        } catch (err) {
          failures.push(`${item.label}: ${err instanceof Error ? err.message : err}`);
        }
      }
      return failures;
    },
  };
}

/** Ring buffer of a child's output, so a failure can say what the app printed. */
function tailOf(/** @type {import("node:child_process").ChildProcess} */ child) {
  /** @type {string[]} */
  const lines = [];
  const take = (/** @type {Buffer} */ chunk) => {
    lines.push(...chunk.toString().split("\n").filter(Boolean));
    if (lines.length > LOG_TAIL_LINES) lines.splice(0, lines.length - LOG_TAIL_LINES);
  };
  child.stdout?.on("data", take);
  child.stderr?.on("data", take);
  return () => lines.join("\n");
}

/** SIGTERM, then SIGKILL after a grace period; resolves once the process is gone. */
async function killProcess(/** @type {import("node:child_process").ChildProcess} */ child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill("SIGTERM");
  const grace = sleep(3000).then(() => child.kill("SIGKILL"));
  await Promise.race([exited, grace]);
  await exited;
}

/**
 * Starts Xvfb on a free display chosen by the server itself (-displayfd), so parallel runs and the
 * operator's own :0 can never collide. Never falls back to the operator's display.
 * @returns {Promise<{child: import("node:child_process").ChildProcess, display: string, tail: () => string}>}
 */
async function startXvfb() {
  if (!onPath("Xvfb")) throw new Error(NO_XVFB);
  const child = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1280x800x24", "-nolisten", "tcp"], {
    stdio: ["ignore", "pipe", "pipe", "pipe"],
  });
  const tail = tailOf(child);
  const fdStream = /** @type {import("node:stream").Readable} */ (child.stdio[3]);
  const display = await new Promise((resolve, reject) => {
    let text = "";
    const timer = setTimeout(() => reject(new Error(`Xvfb did not report a display in 10s\n${tail()}`)), 10_000);
    fdStream.on("data", (chunk) => {
      text += chunk.toString();
      if (text.includes("\n")) {
        clearTimeout(timer);
        resolve(text.trim());
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Xvfb exited (code ${code}) before reporting a display\n${tail()}`));
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
  return { child, display: `:${display}`, tail };
}

/**
 * Starts icewm (else openbox) and waits until it is the display's window manager. Readiness is
 * probed with `xprop -root _NET_SUPPORTING_WM_CHECK`, which a running EWMH window manager sets.
 * xprop is not part of every minimal install (Debian: x11-utils); without it there is no reliable
 * probe, so the fallback is a bounded one-second wait plus a check that the WM did not die.
 */
async function startWindowManager(/** @type {NodeJS.ProcessEnv} */ env) {
  const wm = ["icewm", "openbox"].find(onPath);
  if (!wm) throw new Error(NO_WM);
  const child = spawn(wm, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  const tail = tailOf(child);
  const died = () => new Error(`${wm} exited (code ${child.exitCode}) on ${env.DISPLAY}\n${tail()}`);
  if (!onPath("xprop")) {
    await sleep(1000);
    if (child.exitCode !== null) throw died();
    return { child, name: wm };
  }
  const deadline = Date.now() + WM_READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw died();
    const probe = spawnSync("xprop", ["-root", "_NET_SUPPORTING_WM_CHECK"], { env, encoding: "utf8" });
    if (probe.status === 0 && /window id/.test(probe.stdout)) return { child, name: wm };
    await sleep(100);
  }
  throw new Error(
    `${wm} did not become the window manager of ${env.DISPLAY} in ${WM_READY_TIMEOUT_MS / 1000}s\n${tail()}`,
  );
}

/** Writes the temp workspace, launcher config, server config and Electron storage dir. */
function makeTempHome(/** @type {Record<string, any>} */ opts) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-e2e-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  for (const sub of opts.workspaceDirs ?? []) mkdirSync(join(workspace, sub), { recursive: true });
  const config = join(dir, "config.json");
  const servers = join(dir, "servers.json");
  const userData = join(dir, "userData");
  mkdirSync(userData);
  // tmux keeps its sockets in $TMUX_TMPDIR/tmux-<uid>/. Inside the temp dir they die with it and
  // never show up in the operator's /run/tmux/<uid> (kill-server leaves the socket file behind).
  const tmuxDir = join(dir, "tmux");
  mkdirSync(tmuxDir);
  writeFileSync(
    config,
    JSON.stringify({
      root: workspace,
      default: "sh",
      launchers: opts.launchers ?? [{ id: "sh", label: "Shell", command: ["sh"] }],
    }),
  );
  writeFileSync(servers, JSON.stringify({ servers: opts.servers ?? [] }));
  // The server polls `claude agents` and `cw` for the operator's real sessions and tickets. Shadow
  // both with commands that fail, so a run (and its screenshots) never shows or touches them.
  const stubs = join(dir, "stub-bin");
  mkdirSync(stubs);
  for (const tool of ["claude", "cw"]) {
    writeFileSync(
      join(stubs, tool),
      `#!/bin/sh\necho "${tool}: unavailable in the hermetic e2e harness" >&2\nexit 127\n`,
      {
        mode: 0o755,
      },
    );
  }
  return { dir, workspace, config, servers, userData, stubs, tmuxDir };
}

/** The test file's name without `.e2e.mjs`, so screenshots group by suite. */
function suiteName() {
  return basename(process.argv[1] ?? "e2e").replace(/(\.e2e)?\.mjs$/, "");
}

/**
 * @param {{launchers?: object[], servers?: object[], workspaceDirs?: string[]}} [opts]
 * @returns {Promise<{
 *   app: import("playwright-core").ElectronApplication,
 *   page: import("playwright-core").Page,
 *   root: string,
 *   tmuxSocket: string,
 *   tmux: (args: string[]) => string,
 *   shot: (name: string) => Promise<string>,
 *   waitForTerminal: (pattern: RegExp, timeoutMs?: number) => Promise<string>,
 *   close: () => Promise<void>,
 * }>}
 */
export async function launchCockpit(opts = {}) {
  const cleanup = cleanupStack();
  // Safety net for a test process that dies before close(): synchronous, best-effort.
  /** @type {(() => void)[]} */
  const exitHooks = [];
  const onExit = () => {
    for (const hook of exitHooks.toReversed()) {
      try {
        hook();
      } catch {
        // nothing left to report to at process exit
      }
    }
  };
  process.once("exit", onExit);
  // A terminated test run must still release everything: process.exit() runs the 'exit' handler.
  const onSignal = (/** @type {NodeJS.Signals} */ signal) => process.exit(128 + (signal === "SIGINT" ? 2 : 15));
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  cleanup.add("exit hook", () => {
    process.off("exit", onExit);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  });

  try {
    const home = makeTempHome(opts);
    cleanup.add("temp dir", () => rmSync(home.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }));
    exitHooks.push(() => {
      // Hooks run in reverse, so every process is already signalled; give Chromium's helper
      // processes a moment to die before removing the directory they were still writing into.
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 700);
      rmSync(home.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    });

    const xvfb = await startXvfb();
    cleanup.add("Xvfb", () => killProcess(xvfb.child));
    exitHooks.push(() => void xvfb.child.kill("SIGKILL"));

    const tmuxSocket = `cockpit-e2e-${process.pid}-${randomBytes(3).toString("hex")}`;
    const tmuxEnv = { ...process.env, TMUX_TMPDIR: home.tmuxDir };
    /** @param {string[]} args */
    const tmux = (args) => spawnSync("tmux", ["-u", "-L", tmuxSocket, ...args], { env: tmuxEnv, encoding: "utf8" });
    const killTmux = () => void tmux(["kill-server"]);
    cleanup.add("tmux server", killTmux);
    exitHooks.push(killTmux);

    const inherited = Object.fromEntries(Object.entries(process.env).filter(([key]) => !DROPPED_ENV.test(key)));
    const env = {
      ...inherited,
      TMUX_TMPDIR: home.tmuxDir,
      PATH: `${home.stubs}${delimiter}${process.env.PATH ?? ""}`,
      DISPLAY: xvfb.display,
      COCKPIT_DESKTOP_PORT: "0",
      COCKPIT_CONFIG: home.config,
      COCKPIT_SERVER_CONFIG: home.servers,
      COCKPIT_TMUX_SOCKET: tmuxSocket,
      COCKPIT_USER_DATA: home.userData,
      LANG: "C", // proves tmux is always run with -u
    };

    const wm = await startWindowManager(env);
    cleanup.add("window manager", () => killProcess(wm.child));
    exitHooks.push(() => void wm.child.kill("SIGKILL"));

    // --ozone-platform=x11: never let Electron pick Wayland from XDG_SESSION_TYPE.
    // No --no-sandbox: the sandbox is a security boundary, CI relaxes the runner instead.
    const app = await _electron.launch({
      args: ["--ozone-platform=x11", "."],
      cwd: REPO_ROOT,
      env: /** @type {Record<string, string>} */ (env),
      timeout: STEP_TIMEOUT_MS,
    });
    const appProcess = app.process();
    const appTail = tailOf(appProcess);
    cleanup.add("electron", async () => {
      await Promise.race([app.close().catch(() => undefined), sleep(5000)]);
      await killProcess(appProcess);
    });
    exitHooks.push(() => void appProcess.kill("SIGKILL"));

    /** @type {string[]} */
    const pageErrors = [];
    const page = await app.firstWindow({ timeout: STEP_TIMEOUT_MS });
    page.on("pageerror", (err) => void pageErrors.push(err.message));
    page.on("console", (msg) => msg.type() === "error" && pageErrors.push(`console.error: ${msg.text()}`));
    try {
      await page.locator("#treelist .noderow").first().waitFor({ timeout: STEP_TIMEOUT_MS });
    } catch (err) {
      const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
      throw new Error(
        `cockpit window never showed the workspace tree (${reason})\n` +
          `page errors:\n${pageErrors.join("\n") || "(none)"}\nelectron output:\n${appTail() || "(none)"}`,
      );
    }

    let closed = false;
    return {
      app,
      page,
      root: home.workspace,
      tmuxSocket,
      tmux: (args) => tmux(args).stdout,
      async shot(name) {
        if (!/^[\w.-]+$/.test(name))
          throw new Error(`shot name must be a plain file name, got ${JSON.stringify(name)}`);
        const dir = join(RESULTS_DIR, suiteName());
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `${name}.png`);
        await page.screenshot({ path });
        return path;
      },
      async waitForTerminal(pattern, timeoutMs = 10_000) {
        const deadline = Date.now() + timeoutMs;
        let text = "";
        do {
          const names = tmux(["list-sessions", "-F", "#{session_name}"]).stdout.split("\n").filter(Boolean);
          text = names.map((name) => tmux(["capture-pane", "-p", "-t", `=${name}:`]).stdout).join("\n");
          if (pattern.test(text)) return text;
          await sleep(100);
        } while (Date.now() < deadline);
        throw new Error(
          `terminal never showed ${pattern} within ${timeoutMs}ms; screen was:\n${text || "(no sessions)"}`,
        );
      },
      async close() {
        if (closed) return;
        closed = true;
        const failures = await cleanup.run();
        if (failures.length > 0) throw new Error(`e2e cleanup problems:\n${failures.join("\n")}`);
      },
    };
  } catch (err) {
    const failures = await cleanup.run();
    if (failures.length > 0 && err instanceof Error) err.message += `\n(cleanup also failed: ${failures.join("; ")})`;
    throw err;
  }
}

/**
 * Puts keyboard focus in the terminal of the active tab's focused pane (clicks its `.xterm`).
 * @param {import("playwright-core").Page} page
 */
export async function focusTerminal(page) {
  await page.locator(".tabview.active .pane.focused .xterm").first().click();
}

/**
 * Types into the terminal of the focused pane: focuses it, then presses the key chord
 * (playwright syntax, e.g. "Control+Shift+T" or "Enter").
 * @param {import("playwright-core").Page} page
 * @param {string} keys
 */
export async function pressInTerminal(page, keys) {
  await focusTerminal(page);
  await page.keyboard.press(keys);
}

/**
 * Sends a key chord to the window as native input (webContents.sendInputEvent), the way the
 * operating system delivers a physical key. Needed for shortcuts handled in the Electron main
 * process: Playwright's page.keyboard dispatches through CDP, which never reaches the window's
 * `before-input-event`. Pass the chord in Electron accelerator syntax, e.g. "Control+Alt+R".
 * @param {import("playwright-core").ElectronApplication} app
 * @param {string} chord
 */
export async function pressNativeKey(app, chord) {
  const parts = chord.split("+");
  const keyCode = /** @type {string} */ (parts.pop());
  const modifiers = parts.map((m) => m.toLowerCase());
  await app.evaluate(
    ({ BrowserWindow }, { keyCode, modifiers }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!contents) throw new Error("no window to send a key to");
      const event = { keyCode, modifiers: /** @type {never} */ (modifiers) };
      contents.sendInputEvent({ type: "keyDown", ...event });
      contents.sendInputEvent({ type: "keyUp", ...event });
    },
    { keyCode, modifiers },
  );
}
