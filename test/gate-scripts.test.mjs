// The gate is only worth something if it fails when it should. These tests run
// the real scripts/check-no-suppressions.sh and scripts/ci-local.sh in throwaway
// directories. Marker text is assembled at runtime so this file does not trip the
// scanner it is testing.

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = join(HERE, "..", "scripts");
const marker = (...parts) => parts.join("");

// Child processes must not inherit GIT_DIR / GIT_INDEX_FILE etc. (e.g. when the gate is
// run from a git hook), or the scanner tests would operate on the outer repository.
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
// Resolve tools through the shell rather than hardcoding paths (/bin/bash, which).
const resolve = (tool) => execFileSync("sh", ["-c", `command -v ${tool}`], { encoding: "utf8" }).trim();
const BASH = resolve("bash");

let work;
before(() => {
  work = mkdtempSync(join(tmpdir(), "cockpit-gate-"));
});
after(() => rmSync(work, { recursive: true, force: true }));

/** A fresh git repo containing the scanner, plus the given files. */
function scanRepo(name, files) {
  const dir = join(work, name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(join(SCRIPTS, "check-no-suppressions.sh"), join(dir, "scripts", "check-no-suppressions.sh"));
  execFileSync("git", ["init", "-q"], { cwd: dir, env: cleanEnv });
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}
const scan = (dir, env = cleanEnv) =>
  spawnSync(BASH, [join(dir, "scripts", "check-no-suppressions.sh")], { cwd: dir, encoding: "utf8", env });

test("scanner: a clean tree passes", () => {
  const dir = scanRepo("clean", { "a.mjs": "export const x = 1;\n", "b.py": "x = 1\n" });
  const r = scan(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no suppression comments/);
});

test("scanner: every suppression marker, in every language, is caught", () => {
  const cases = {
    "ts-ignore.mjs": `// ${marker("@ts-", "ignore")}\n`,
    "ts-expect.mjs": `// ${marker("@ts-", "expect-error")}\n`,
    "ts-nocheck.js": `// ${marker("@ts-", "nocheck")}\n`,
    "biome.mjs": `// ${marker("biome-", "ignore")} lint/x: reason\n`,
    "eslint.mjs": `/* ${marker("eslint-", "disable")} */\n`,
    "prettier.html": `<!-- ${marker("prettier-", "ignore")} -->\n`,
    "noqa.py": `import os  # ${marker("no", "qa")}\n`,
    "noqa-code.py": `import os  # ${marker("no", "qa")}: F401\n`,
    "ruff-file.py": `# ${marker("ruff: ", "noqa")}\n`,
    "fmt-off.py": `# ${marker("fmt: ", "off")}\n`,
    "fmt-skip.py": `x = 1  # ${marker("fmt: ", "skip")}\n`,
    "isort.py": `import os  # ${marker("isort: ", "skip")}\n`,
    "type-ignore.py": `x: int = "a"  # ${marker("type: ", "ignore")}[assignment]\n`,
    "pyright.py": `x = 1  # ${marker("pyright: ", "ignore")}\n`,
    "mypy.py": `# ${marker("mypy: ", "ignore-errors")}\n`,
    "pylint.py": `# ${marker("pylint: ", "disable")}=all\n`,
  };
  for (const [file, content] of Object.entries(cases)) {
    const r = scan(scanRepo(`marker-${file}`, { [file]: content }));
    assert.equal(r.status, 1, `${file} should fail the scan; got ${r.status}: ${r.stderr}`);
    assert.ok(r.stderr.includes(file), `${file} should be named in the output: ${r.stderr}`);
  }
});

test("scanner: file names with spaces are scanned, not skipped", () => {
  const r = scan(scanRepo("spaces", { "sp ace.mjs": `// ${marker("@ts-", "expect-error")}\n` }));
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /sp ace\.mjs/);
  // ...and a clean file with a space in its name is a pass, not a grep error swallowed as one.
  assert.equal(scan(scanRepo("spaces-clean", { "sp ace.mjs": "export {};\n" })).status, 0);
});

test("scanner: non-ASCII file names (which git quotes without -z) are scanned and named", () => {
  const r = scan(scanRepo("unicode", { "héllo wörld.mjs": `// ${marker("@ts-", "ignore")}\n` }));
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /héllo wörld\.mjs/);
});

test("scanner: ignores the scripts directory, docs, and gitignored files", () => {
  const r = scan(
    scanRepo("excluded", {
      "scripts/helper.mjs": `// ${marker("@ts-", "ignore")}\n`,
      "README.md": `mentions ${marker("@ts-", "ignore")} in prose\n`,
      ".gitignore": "vendor/\n",
      "vendor/lib.mjs": `// ${marker("@ts-", "ignore")}\n`,
      "ok.mjs": "export {};\n",
    }),
  );
  assert.equal(r.status, 0, r.stderr);
});

test("scanner: fails closed when grep cannot read a listed file (even as root)", () => {
  const dir = scanRepo("unreadable", { "ok.mjs": "export {};\n" });
  symlinkSync(join(dir, "does-not-exist.mjs"), join(dir, "dangling.mjs")); // listed by git, unreadable by grep
  const r = scan(dir);
  assert.notEqual(r.status, 0, "an unreadable file must not read as clean");
  assert.match(r.stderr, /refusing to call the tree clean/);
});

test("scanner: fails closed when git cannot list files (not a work tree, bad GIT_DIR)", () => {
  // A planted violation must NOT slip through just because the listing failed.
  const notRepo = join(work, "not-a-repo");
  mkdirSync(join(notRepo, "scripts"), { recursive: true });
  copyFileSync(join(SCRIPTS, "check-no-suppressions.sh"), join(notRepo, "scripts", "check-no-suppressions.sh"));
  writeFileSync(join(notRepo, "bad.mjs"), `// ${marker("@ts-", "ignore")}\n`);
  const a = scan(notRepo, { ...cleanEnv, GIT_CEILING_DIRECTORIES: work });
  assert.notEqual(a.status, 0, `non-git directory must fail, got ${a.status}: ${a.stdout}`);
  assert.doesNotMatch(a.stdout, /^no suppression comments/m);

  const repo = scanRepo("bad-gitdir", { "bad.mjs": `// ${marker("@ts-", "ignore")}\n` });
  const b = scan(repo, { ...cleanEnv, GIT_DIR: join(work, "nowhere") });
  assert.notEqual(b.status, 0, `bad GIT_DIR must fail, got ${b.status}: ${b.stdout}`);
  assert.doesNotMatch(b.stdout, /^no suppression comments/m);
});

test("scanner: a tree with no source files to scan is an error, not a pass", () => {
  const r = scan(scanRepo("empty", { "README.md": "docs only\n" }));
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /no source files found to scan/);
});

// ---- ci-local.sh: preflight and fail-fast step naming, with stub tools ----

/** A repo with ci-local.sh and a stubbed PATH. `stubs` maps tool -> shell body. */
function gateRepo(name, stubs) {
  const dir = join(work, name);
  const bin = join(dir, "bin");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  mkdirSync(bin, { recursive: true });
  copyFileSync(join(SCRIPTS, "ci-local.sh"), join(dir, "scripts", "ci-local.sh"));
  // A no-op suppression check keeps this test about the gate wrapper only.
  writeFileSync(join(dir, "scripts", "check-no-suppressions.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  chmodSync(join(dir, "scripts", "ci-local.sh"), 0o755);
  symlinkSync(resolve("dirname"), join(bin, "dirname"));
  for (const [tool, body] of Object.entries(stubs))
    writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return { dir, bin };
}
const runGate = ({ dir, bin }) =>
  spawnSync(BASH, [join(dir, "scripts", "ci-local.sh")], {
    cwd: dir,
    encoding: "utf8",
    env: { PATH: bin },
  });

const GATE_TOOLS = { node: "exit 0", pnpm: "exit 0", uv: "exit 0", tmux: "exit 0", python3: "exit 0" };
const E2E_TOOLS = { Xvfb: "exit 0", xprop: "exit 0", icewm: "exit 0" };

test("ci-local.sh: refuses to run without tmux (the integration test would silently skip)", () => {
  const { tmux: _tmux, ...withoutTmux } = { ...GATE_TOOLS, ...E2E_TOOLS };
  const r = runGate(gateRepo("no-tmux", withoutTmux));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing required tool: tmux/);
});

for (const tool of ["python3", "Xvfb", "xprop"]) {
  test(`ci-local.sh: refuses to run without ${tool} (e2e would fail late and loudly)`, () => {
    const present = { ...GATE_TOOLS, ...E2E_TOOLS };
    delete present[tool];
    const r = runGate(gateRepo(`no-${tool}`, present));
    assert.equal(r.status, 1);
    assert.match(r.stderr, new RegExp(`missing required tool: ${tool}`));
  });
}

test("ci-local.sh: refuses to run without a window manager, accepts either icewm or openbox", () => {
  const { icewm: _icewm, ...noWm } = { ...GATE_TOOLS, ...E2E_TOOLS };
  const none = runGate(gateRepo("no-wm", noWm));
  assert.equal(none.status, 1);
  assert.match(none.stderr, /missing required tool: a window manager \(icewm or openbox\)/);
  const openbox = runGate(gateRepo("openbox", { ...noWm, openbox: "exit 0", pnpm: "exit 0" }));
  assert.equal(openbox.status, 0, openbox.stderr);
});

test("ci-local.sh: stops at the first failing step and names it", () => {
  const g = gateRepo("fail-fast", {
    ...GATE_TOOLS,
    ...E2E_TOOLS,
    // install passes, biome fails, so nothing after biome may run
    pnpm: 'case "$*" in "exec biome"*) echo "biome says no" >&2; exit 1;; "exec tsc"*|test) echo "LATER STEP RAN" >&2;; esac; exit 0',
  });
  const r = runGate(g);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /GATE FAILED at: biome: lint \+ format \+ imports/);
  assert.doesNotMatch(r.stderr, /LATER STEP RAN/);
  assert.match(r.stdout, /==> install: node deps/);
  assert.match(r.stdout, /==> install: python deps/);
});

test("ci-local.sh: all steps green prints GATE PASSED", () => {
  const r = runGate(gateRepo("all-green", { ...GATE_TOOLS, ...E2E_TOOLS }));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /GATE PASSED/);
});
