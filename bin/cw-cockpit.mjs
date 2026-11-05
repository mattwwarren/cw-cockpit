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
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkElectron, checkEnvironment, formatFindings, hasFatal } from "../preflight.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);

const USAGE = `cw-cockpit: a cockpit over Claude Code sessions, the cw queue, and a workspace launcher.

Usage:
  cw-cockpit             check the environment, then open the window
  cw-cockpit --check     print every environment check and exit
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

const findings = [
  ...checkEnvironment(),
  checkElectron({ installScript: join(root, "node_modules", "electron", "install.js") }),
];
if (args.includes("--check")) {
  for (const line of formatFindings(findings, { all: true })) console.log(line);
  process.exit(hasFatal(findings) ? 1 : 0);
}
for (const line of formatFindings(findings)) console.error(line);
if (hasFatal(findings)) process.exit(1);

// The electron package exports the path of its binary (the type declarations describe the
// in-app API instead, hence require rather than import).
let electronPath;
try {
  electronPath = createRequire(import.meta.url)("electron");
} catch (err) {
  console.error(`Electron is not installed correctly: ${err instanceof Error ? err.message : err}`);
  console.error("Try: npm rebuild electron   (or reinstall cw-cockpit)");
  process.exit(1);
}
if (typeof electronPath !== "string") {
  console.error("Could not locate the Electron binary.");
  process.exit(1);
}

const child = spawn(electronPath, [root, ...args], { stdio: "inherit" });
child.on("error", (err) => {
  console.error(`could not start Electron: ${err.message}`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
