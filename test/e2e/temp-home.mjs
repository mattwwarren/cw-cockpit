// The e2e harness's temp home: workspace, launcher and server configs, Electron storage, tmux
// socket dir and stub `claude` / `cw` binaries. Everything lives under one temp dir.

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Writes the temp workspace, launcher config, server config and Electron storage dir.
 * Options: workspaceDirs, workspaceFiles, launchers, servers, cwFixtures. */
export function makeTempHome(/** @type {Record<string, any>} */ opts) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-e2e-"));
  const workspace = join(dir, "workspace");
  mkdirSync(workspace);
  for (const sub of opts.workspaceDirs ?? []) mkdirSync(join(workspace, sub), { recursive: true });
  for (const file of opts.workspaceFiles ?? []) {
    const target = join(workspace, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, { mode: file.mode ?? 0o644 });
  }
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
  writeFileSync(servers, JSON.stringify({ root: workspace, servers: opts.servers ?? [] }));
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
  // `cwFixtures: true` makes the cw stub answer the four read commands with the captured fixtures in
  // test/fixtures (real cw output, redacted), so the rail shows real-shaped queue states.
  if (opts.cwFixtures) {
    const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
    const answers = {
      "dev-queue tasks --json": "dev_queue_tasks.json",
      "queue peek --json": "queue_peek.json",
      "dev-queue status --json": "dev_queue_status.json",
      "session list --json": "session_list.json",
    };
    const cases = Object.entries(answers).map(([args, file]) => `  "${args}") cat "${join(fixtures, file)}" ;;`);
    writeFileSync(
      join(stubs, "cw"),
      `#!/bin/sh\ncase "$*" in\n${cases.join("\n")}\n  *) echo "cw: unavailable in the hermetic e2e harness" >&2; exit 127 ;;\nesac\n`,
      { mode: 0o755 },
    );
  }
  return { dir, workspace, config, servers, userData, stubs, tmuxDir };
}
