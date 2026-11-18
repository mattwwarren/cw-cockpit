#!/usr/bin/env node
// `cw-cockpit`: check the environment, then open the cockpit window (Electron).
//
//   cw-cockpit              check, then launch
//   cw-cockpit --check      print every check and exit (non-zero if one is fatal)
//   cw-cockpit --version
//
// Any other arguments are passed through to the app.

import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { repairElectron } from "../electron-repair.mjs";
import { installLauncher, uninstallLauncher } from "../launcher-install.mjs";
import { checkElectron, checkEnvironment, formatFindings, hasFatal } from "../preflight.mjs";
import { applyLaunchEnv } from "../shell-env.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

const USAGE = `cw-cockpit: a cockpit over Claude Code sessions, the cw queue, and a workspace launcher.

Usage:
  cw-cockpit             check the environment, then open the window
  cw-cockpit --check     print every environment check and exit
  cw-cockpit --install-launcher    add an app with the cockpit icon you can pin to the Dock
                                   (macOS: ~/Applications/CW Cockpit.app; Linux: application menu)
  cw-cockpit --uninstall-launcher  remove it again
  cw-cockpit --version

Needs: tmux 3.2+, python3 3.9+, and (optionally) claude. Presets live in
~/.config/cw-cockpit/config.json and can be edited from the app.`;

if (args.includes("--help") || args.includes("-h")) {
  console.log(USAGE);
  process.exit(0);
}
if (args.includes("--version") || args.includes("-v")) {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  console.log(pkg.version);
  process.exit(0);
}

if (args.includes("--uninstall-launcher")) {
  try {
    const { path, removed } = uninstallLauncher();
    console.log(removed ? `removed ${path}` : `nothing to remove at ${path}`);
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

// A skipped download is repaired in place on a real launch (and for --install-launcher), when
// someone can see it; --check only reports, so it stays read-only and offline.
const checkOnly = args.includes("--check");
const found = checkElectron();
const electron = checkOnly ? found : repairElectron(found, { recheck: checkElectron });
// Installing the launcher needs only Electron itself: the app reports a missing tmux or python3
// in a dialog when it opens.
if (args.includes("--install-launcher")) {
  try {
    if (electron.path === undefined) throw new Error(electron.message);
    const { path, note } = installLauncher({ root, electronExe: electron.path });
    console.log(`installed ${path}\n${note}`);
    process.exit(0);
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

// From here PATH and the locale matter (tmux, python3, claude, pbcopy). Started from the Dock or a
// launcher there is no shell PATH and no UTF-8 locale; a terminal already has both. Neither flag
// above needs them, so neither pays for it.
applyLaunchEnv();
const findings = [...checkEnvironment(), electron];
if (checkOnly) {
  for (const line of formatFindings(findings, { all: true })) console.log(line);
  process.exit(hasFatal(findings) ? 1 : 0);
}
for (const line of formatFindings(findings)) console.error(line);
if (hasFatal(findings) || electron.path === undefined) process.exit(1);

const child = spawn(electron.path, [root, ...args], { stdio: "inherit" });
child.on("error", (err) => {
  console.error(`could not start Electron: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
