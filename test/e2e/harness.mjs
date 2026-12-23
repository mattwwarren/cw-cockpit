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
//
// Files run in parallel, so nothing here may be shared between launches. Three ports are picked free and
// bound later, so another launch could take one in between. Accepted (#122): the kernel picks from
// thousands of ephemeral ports, and a lost race fails the test instead of passing it.
//   - the desktop window's port (main.mjs, COCKPIT_DESKTOP_PORT=0), bound by server.mjs moments later
//   - the LAN companion's port (startLanCompanion below), bound once its process is up
//   - the DevTools port (debug-switch.e2e.mjs), bound during the app's startup, the longest gap

import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron } from "playwright-core";
import { DEFAULT_DESKTOP_PORT, pickPort } from "../../ports.mjs";
import { killProcess, sleep, startWindowManager, startXvfb, tailOf } from "./display.mjs";
import { until } from "./flows.mjs";
import { launchEnv } from "./launch-env.mjs";
import { makeTempHome } from "./temp-home.mjs";

// Helpers tests import from here; they live in their own modules by responsibility.
export { focusTerminal, pressInTerminal, pressNativeKey } from "./terminal-keys.mjs";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const RESULTS_DIR = join(REPO_ROOT, "test-results");
const STEP_TIMEOUT_MS = 20_000;
// Inherited variables that would point the app at the operator's own session, storage or tooling.
const DROPPED_ENV =
  /^(COCKPIT_|ELECTRON_)|^(NODE_OPTIONS|DBUS_SESSION_BUS_ADDRESS|XAUTHORITY|WAYLAND_DISPLAY|TMUX|TMUX_PANE)$/;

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

/** The test file's name without `.e2e.mjs`, so screenshots group by suite. */
function suiteName() {
  return basename(process.argv[1] ?? "e2e").replace(/(\.e2e)?\.mjs$/, "");
}

/**
 * @param {{launchers?: object[], servers?: object[], workspaceDirs?: string[], workspaceFiles?: {path: string, content: string, mode?: number}[], cwFixtures?: boolean, stubs?: Record<string, string>, missing?: string[], appearance?: object, keybindings?: object, artServerUrl?: string, displaySize?: { width: number, height: number }, contentSize?: { width: number, height: number }, electronArgs?: string[], env?: Record<string, string>}} [opts]
 * @returns {Promise<{
 *   app: import("playwright-core").ElectronApplication,
 *   page: import("playwright-core").Page,
 *   root: string,
 *   configPath: string,
 *   sessionRecords: string,
 *   claudeSessions: string,
 *   tmuxSocket: string,
 *   output: () => string,
 *   tmux: (args: string[]) => string,
 *   shot: (name: string, targetPage?: import("playwright-core").Page) => Promise<string>,
 *   startLanCompanion: () => Promise<string>,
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

    const xvfb = await startXvfb(opts.displaySize);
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
    const isolation = {
      TMUX_TMPDIR: home.tmuxDir,
      PATH: `${home.stubs}${delimiter}${home.path}`,
      DISPLAY: xvfb.display,
      COCKPIT_DESKTOP_PORT: "0",
      COCKPIT_CONFIG: home.config,
      COCKPIT_SERVER_CONFIG: home.servers,
      COCKPIT_TMUX_SOCKET: tmuxSocket,
      COCKPIT_USER_DATA: home.userData,
      COCKPIT_SESSION_RECORDS: home.sessionRecords,
      COCKPIT_CLAUDE_SESSIONS: home.claudeSessions,
      LANG: "C", // proves tmux is always run with -u
    };
    // `opts.env` is a suite's own switches (e.g. COCKPIT_REMOTE_DEBUG_PORT), never the isolation above.
    const env = launchEnv({ inherited, dir: home.dir, suite: opts.env, isolation });

    const wm = await startWindowManager(env);
    cleanup.add("window manager", () => killProcess(wm.child));
    exitHooks.push(() => void wm.child.kill("SIGKILL"));

    // --ozone-platform=x11: never let Electron pick Wayland from XDG_SESSION_TYPE.
    // No --no-sandbox: the sandbox is a security boundary, CI relaxes the runner instead.
    const app = await _electron.launch({
      args: ["--ozone-platform=x11", ...(opts.electronArgs ?? []), "."],
      cwd: REPO_ROOT,
      env: /** @type {Record<string, string>} */ (env),
      timeout: STEP_TIMEOUT_MS,
    });
    // LAUNCH_MARKER, spelled out: the external tier may import this file but not scripts/.
    process.stderr.write("cockpit-e2e:launch\n"); // counted per file by scripts/e2e-timing-reporter.mjs
    const appProcess = app.process();
    const appTail = tailOf(appProcess);
    cleanup.add("electron", async () => {
      // A test may leave a config editor with unsaved changes open; quitting would then wait for an
      // operator's answer (exit-guard.mjs). Close editors first so teardown never waits on a question.
      await app
        .windows()[0]
        ?.evaluate(() => {
          for (const d of document.querySelectorAll("dialog.ce")) if (d instanceof HTMLDialogElement) d.close();
        })
        .catch(() => undefined);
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
    // A test window on the stable port takes it from the operator's next launch, which then opens
    // on a random origin without the saved pane layout. COCKPIT_DESKTOP_PORT=0 must prevent that.
    if (Number(new URL(page.url()).port) === DEFAULT_DESKTOP_PORT) {
      throw new Error(`e2e window bound the operator's stable port ${DEFAULT_DESKTOP_PORT}`);
    }

    if (opts.contentSize) {
      const size = opts.contentSize;
      if (![size.width, size.height].every((n) => Number.isSafeInteger(n) && n > 0))
        throw new Error("Invalid native content dimensions");
      await app.evaluate(({ BrowserWindow }, { width, height }) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setPosition(0, 0);
        window.setContentSize(width, height);
      }, size);
      await until(
        `native content size ${size.width}x${size.height}`,
        async () => {
          const [width, height] = await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows()[0].getContentSize(),
          );
          const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
          return (
            width === size.width && height === size.height && viewport.width === width && viewport.height === height
          );
        },
        STEP_TIMEOUT_MS,
      );
    }
    let closed = false;
    return {
      app,
      page,
      root: home.workspace,
      configPath: home.config,
      sessionRecords: home.sessionRecords,
      claudeSessions: home.claudeSessions,
      tmuxSocket,
      output: appTail, // the last lines the app printed (stdout and stderr)
      tmux: (args) => tmux(args).stdout,
      async startLanCompanion() {
        const host = Object.values(networkInterfaces())
          .flat()
          .find((entry) => entry?.family === "IPv4" && !entry.internal)?.address;
        if (!host) throw new Error("the LAN companion needs a non-loopback IPv4 address");
        const port = await pickPort(0, host);
        const token = randomBytes(16).toString("hex");
        const companion = spawn(process.execPath, ["server.mjs"], {
          cwd: REPO_ROOT,
          env: { ...env, COCKPIT_HOST: host, PORT: String(port), COCKPIT_TOKEN: token, COCKPIT_ALLOW_LAN_LAUNCH: "0" },
          stdio: ["ignore", "pipe", "pipe"],
        });
        cleanup.add("LAN companion", () => killProcess(companion));
        exitHooks.push(() => void companion.kill("SIGKILL"));
        const tail = tailOf(companion);
        let spawnError;
        companion.once("error", (error) => {
          spawnError = error;
        });
        await until(
          "LAN companion to listen",
          () => {
            if (spawnError) throw spawnError;
            if (companion.exitCode !== null || companion.signalCode !== null)
              throw new Error(`LAN companion exited before listening\n${tail()}`);
            return tail().includes("cw-cockpit listening:");
          },
          STEP_TIMEOUT_MS,
        );
        return `http://${host}:${port}/?t=${token}`;
      },
      async shot(name, targetPage = page) {
        if (!/^[\w.-]+$/.test(name))
          throw new Error(`shot name must be a plain file name, got ${JSON.stringify(name)}`);
        const dir = join(RESULTS_DIR, suiteName());
        mkdirSync(dir, { recursive: true });
        const path = join(dir, `${name}.png`);
        await targetPage.screenshot({ path });
        return path;
      },
      async waitForTerminal(pattern, timeoutMs = 30_000) {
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
