import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FAKE_TMUX = "/tmp/fake-tmux-socket,1,0";

// A stub client that reports whether it inherited TMUX / TMUX_PANE. A real client only refuses
// when its tty collides with a pane tty, which is timing-dependent, so this is the deterministic check.
// stdin stays open: the bridge exits as soon as its stdin reaches EOF.
function runBridge(mode, target) {
  const bin = mkdtempSync(join(tmpdir(), "bridge-bin-"));
  for (const name of ["tmux", "claude"]) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\necho "${name} TMUX=\${TMUX-unset} TMUX_PANE=\${TMUX_PANE-unset} done"\nsleep 30\n`,
    );
    chmodSync(join(bin, name), 0o755);
  }
  return new Promise((resolve, reject) => {
    const child = spawn("python3", ["-I", join(ROOT, "pty_bridge.py"), mode, target], {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TMUX: FAKE_TMUX, TMUX_PANE: "%0" },
      stdio: ["pipe", "pipe", "inherit"],
    });
    let out = "";
    const finish = (fn, value) => {
      clearTimeout(timer);
      child.kill("SIGTERM");
      rmSync(bin, { recursive: true, force: true });
      fn(value);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`no output from the bridge: ${JSON.stringify(out)}`)),
      8000,
    );
    child.on("error", (err) => finish(reject, err));
    child.stdout.on("data", (chunk) => {
      out += chunk;
      if (out.includes(" done")) finish(resolve, out);
    });
  });
}

test("pty_bridge: the tmux client does not inherit TMUX or TMUX_PANE", async () => {
  assert.match(await runBridge("tmux", "cockpit-demo"), /tmux TMUX=unset TMUX_PANE=unset/);
});

test("pty_bridge: the claude client is left as it was", async () => {
  assert.match(await runBridge("claude", "0123abcd"), /claude TMUX=\/tmp\/fake-tmux-socket,1,0 TMUX_PANE=%0/);
});
