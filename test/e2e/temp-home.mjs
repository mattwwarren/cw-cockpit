// The e2e harness's temp home: workspace, launcher and server configs, Electron storage, tmux
// socket dir and stub `claude` / `cw` binaries. Everything lives under one temp dir.

import {
  accessSync,
  constants,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Whether the shell would run `file`: an executable regular file (links followed). */
function isExecutable(/** @type {string} */ file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false; // a dangling link, or not ours to run
  }
}

/**
 * Fills `mirror` with a link to every program on PATH except the `missing` ones, which are then really
 * absent (dropping their whole PATH directory could take tmux or python3 with them).
 */
function mirrorPath(/** @type {string} */ mirror, /** @type {string[]} */ missing) {
  mkdirSync(mirror);
  const taken = new Set(missing);
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      continue; // PATH may name directories that do not exist
    }
    for (const name of names) {
      const target = resolve(dir, name);
      if (taken.has(name) || !isExecutable(target)) continue;
      taken.add(name); // the first directory wins, as in a PATH lookup
      symlinkSync(target, join(mirror, name));
    }
  }
}

/** Writes the temp workspace, launcher config, server config and Electron storage dir.
 * Options: workspaceDirs, workspaceFiles, launchers, servers, cwFixtures, missing (tool names that are
 * on no PATH directory: no stub, and the returned `path` leaves out the operator's own). */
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
  // Where the server keeps what ran in each terminal, and where it looks for Claude Code's session
  // files (a test writes those itself): never the operator's.
  const sessionRecords = join(dir, "session-records.json");
  const claudeSessions = join(dir, "claude-sessions");
  mkdirSync(claudeSessions);
  writeFileSync(
    config,
    JSON.stringify({
      root: workspace,
      default: "sh",
      launchers: opts.launchers ?? [{ id: "sh", label: "Shell", command: ["sh"] }],
      ...(opts.artServerUrl ? { artServerUrl: opts.artServerUrl } : {}),
      ...(opts.appearance ? { appearance: opts.appearance } : {}),
      ...(opts.keybindings ? { keybindings: opts.keybindings } : {}),
    }),
  );
  writeFileSync(servers, JSON.stringify({ root: workspace, servers: opts.servers ?? [] }));
  // The server polls `claude agents` and `cw` for the operator's real sessions and tickets. Shadow
  // both with commands that fail, so a run (and its screenshots) never shows or touches them.
  const stubs = join(dir, "stub-bin");
  mkdirSync(stubs);
  /** @type {string[]} */
  const missing = opts.missing ?? [];
  // gsettings too: the desktop theme fallback (desktop-theme.mjs) must not read the operator's desktop.
  for (const tool of ["claude", "cw", "gsettings"].filter((name) => !missing.includes(name))) {
    writeFileSync(
      join(stubs, tool),
      `#!/bin/sh\necho "${tool}: unavailable in the hermetic e2e harness" >&2\nexit 127\n`,
      {
        mode: 0o755,
      },
    );
  }
  // `stubs` replaces a stub with a suite's own script (e.g. a fake `claude` that prints its argv).
  for (const [tool, script] of Object.entries(opts.stubs ?? {})) {
    writeFileSync(join(stubs, tool), script, { mode: 0o755 });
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
  let path = process.env.PATH ?? "";
  if (missing.length > 0) {
    path = join(dir, "path-mirror");
    mirrorPath(path, missing);
  }
  return { dir, workspace, config, servers, userData, stubs, path, tmuxDir, sessionRecords, claudeSessions };
}
