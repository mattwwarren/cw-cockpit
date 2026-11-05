// What a git-URL / npx / global install actually ships. Installing from a URL packs the
// repo with `npm pack` rules, so a runtime file missing from `files` only shows up on the
// machine you install it on. This runs the real packer (offline) and checks the result.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @returns {string[]} */
function packedFiles() {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, npm_config_loglevel: "error" },
  });
  const [info] = JSON.parse(out);
  return info.files.map((f) => f.path);
}

const files = packedFiles();

test("package: every runtime module in the repo root is shipped", () => {
  const rootModules = readdirSync(ROOT).filter((f) => f.endsWith(".mjs"));
  for (const required of ["server.mjs", "main.mjs", "launcher.mjs", "preflight.mjs"]) {
    assert.ok(rootModules.includes(required), `expected ${required} in the repo root, found ${rootModules.join(", ")}`);
  }
  for (const f of rootModules) assert.ok(files.includes(f), `${f} is imported at runtime but not packed`);
});

test("package: the PTY bridge, tmux config, UI and launcher entry point are shipped", () => {
  for (const f of [
    "pty_bridge.py",
    "tmux.conf",
    "bin/cw-cockpit.mjs",
    "public/index.html",
    "public/app.js",
    "public/config-dialog.js",
    "config.example.json",
    "package.json",
  ]) {
    assert.ok(files.includes(f), `${f} missing from the package`);
  }
});

test("package: tests, CI, local tooling and agent state are not shipped", () => {
  for (const f of files) {
    assert.doesNotMatch(f, /^(test|\.github|\.claude|scripts|node_modules)\//, `${f} should not ship`);
  }
  for (const f of ["uv.lock", "pnpm-lock.yaml", "biome.json", "CLAUDE.md"]) {
    assert.ok(!files.includes(f), `${f} should not ship`);
  }
});

test("package: the bin entry exists, has a shebang, and is executable in git", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const bin = pkg.bin?.["cw-cockpit"];
  assert.equal(bin, "bin/cw-cockpit.mjs");
  assert.ok(existsSync(join(ROOT, bin)));
  assert.match(readFileSync(join(ROOT, bin), "utf8"), /^#!\/usr\/bin\/env node\n/);
  assert.ok((statSync(join(ROOT, bin)).mode & 0o111) !== 0, "bin script must be executable");
});

test("package: electron is a runtime dependency (a global install must get the binary)", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(pkg.dependencies?.electron, "electron must be in dependencies, not devDependencies");
  assert.equal(pkg.devDependencies?.electron, undefined);
  assert.match(pkg.dependencies.electron, /^\d+\.\d+\.\d+$/, "electron must be exact-pinned");
});
