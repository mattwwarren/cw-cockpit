// Real tmux checks for the configured-command return shell. Uses a private socket and temp directory.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createTmux } from "../launcher.mjs";

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check, message) {
  const end = Date.now() + 8000;
  while (Date.now() < end) {
    if (check()) return;
    await pause(80);
  }
  assert.fail(message);
}

test("completed and interrupted terminal commands return to a usable shell", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-terminal-it-"));
  const previousTmuxDir = process.env.TMUX_TMPDIR;
  process.env.TMUX_TMPDIR = dir;
  const socket = `cockpit-terminal-${process.pid}-${randomBytes(3).toString("hex")}`;
  const tmux = createTmux({ socket, conf: "/dev/null" });
  const base = ["-u", "-L", socket, "-f", "/dev/null"];
  const run = (...args) => execFileSync("tmux", [...base, ...args], { encoding: "utf8" });
  const capture = (name) => run("capture-pane", "-p", "-t", `=${name}:`);
  const paneStatus = (name) =>
    run("display-message", "-p", "-t", `=${name}:`, "#{pane_current_command}|#{pane_dead}").trim();
  const type = (name, input) => run("send-keys", "-t", `=${name}:`, input, "Enter");

  try {
    const done = await tmux.launch({
      cwd: dir,
      launcher: {
        id: "done",
        label: "Done",
        command: [process.execPath, "-e", "console.log('COMMAND-COMPLETE'); process.exit(23)"],
      },
    });
    await until(
      () => capture(done.name).includes("[command exited with status 23]"),
      "the completed command should report its status and keep its PTY",
    );
    await until(() => paneStatus(done.name).endsWith("|0"), "the login shell should own a live pane");
    type(done.name, "printf SHELL-READY");
    await until(() => capture(done.name).includes("SHELL-READY"), "the login shell should accept input");

    const interrupted = await tmux.launch({
      cwd: dir,
      launcher: {
        id: "wait",
        label: "Wait",
        command: [process.execPath, "-e", "console.log('COMMAND-STARTED'); setInterval(() => {}, 1000)"],
      },
    });
    await until(() => capture(interrupted.name).includes("COMMAND-STARTED"), "the long-running command should start");
    run("send-keys", "-t", `=${interrupted.name}:`, "C-c");
    await until(
      () => capture(interrupted.name).includes("[command exited with status 130]"),
      "Ctrl+C should stop the command and leave the login shell alive",
    );
    await until(
      () => paneStatus(interrupted.name).endsWith("|0"),
      "the interrupted command should return to a live shell",
    );
  } finally {
    try {
      run("kill-server");
    } catch {
      // The server may not have started if setup failed.
    }
    if (previousTmuxDir === undefined) delete process.env.TMUX_TMPDIR;
    else process.env.TMUX_TMPDIR = previousTmuxDir;
    rmSync(dir, { recursive: true, force: true });
  }
});
