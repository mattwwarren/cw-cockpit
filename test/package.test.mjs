// What a git-URL / npx / global install actually ships and whether it works. Installing from a
// URL packs the repo with `npm pack` rules, so a runtime file missing from `files` only shows up
// on the machine you install it on. This runs the real packer (offline) and then boots the
// server from a copy of exactly the packed files in a hoisted layout.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, normalize } from "node:path";
import { before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

/** @type {{ path: string, mode: number }[]} */
let packed = [];
/** @type {string[]} */
let files = [];

// Packed lazily, so a missing or broken npm fails the tests that need it instead of the whole file.
before(() => {
  const out = execFileSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, npm_config_loglevel: "error" },
  });
  packed = JSON.parse(out)[0].files;
  files = packed.map((f) => f.path);
});

test("package: every root module, and everything those modules import, is shipped", () => {
  const rootModules = readdirSync(ROOT).filter((f) => f.endsWith(".mjs"));
  for (const required of [
    "server.mjs",
    "main.mjs",
    "launcher.mjs",
    "preflight.mjs",
    "ports.mjs",
    "shell-env.mjs",
    "launcher-install.mjs",
  ]) {
    assert.ok(rootModules.includes(required), `expected ${required} in the repo root, found ${rootModules.join(", ")}`);
  }
  // Follow the real relative imports of every shipped module rather than trusting a glob: a new
  // import of a .json or .cjs file (or a file outside the `files` globs) is caught here.
  for (const f of files.filter((p) => p.endsWith(".mjs"))) {
    const src = readFileSync(join(ROOT, f), "utf8");
    for (const m of src.matchAll(/(?:from|import\()\s*["'](\.{1,2}\/[^"']+)["']/g)) {
      const target = normalize(join(dirname(f), m[1] ?? ""));
      assert.ok(files.includes(target), `${f} imports ${m[1]} but ${target} is not packed`);
    }
  }
  for (const f of rootModules) assert.ok(files.includes(f), `${f} is not packed`);
});

test("package: the PTY bridge, tmux config, UI and launcher entry point are shipped", () => {
  for (const f of [
    "pty_bridge.py",
    "tmux.conf",
    "bin/cw-cockpit.mjs",
    // The launcher icon: main.mjs and launcher-install.mjs read these by path.
    "assets/icon.png",
    "assets/icon.icns",
    // The desktop shell: main.mjs imports these, and the preload is loaded by path (so the import
    // follower above cannot see it).
    "desktop-preload.cjs",
    "window-controls.mjs",
    "main-actions.mjs",
    "desktop-menu.mjs",
    "desktop-capture.mjs",
    "ipc.mjs",
    "public/index.html",
    "public/app.js",
    "public/lib/layout.js",
    "public/core/state.js",
    "public/features/panes.js",
    "public/features/config-editor/index.js",
    "public/styles/config-editor.css",
    "public/styles/config-editor-list.css",
    "public/styles/config-editor-form.css",
    "public/styles/config-editor-keys.css",
    // The bundled font, its stylesheet, and its license: the OFL requires the license to travel with it.
    "public/styles/fonts.css",
    "public/fonts/monaspace-neon-var.woff2",
    "public/fonts/LICENSE-Monaspace.txt",
    "config.example.json",
    "package.json",
    "LICENSE",
  ]) {
    assert.ok(files.includes(f), `${f} missing from the package`);
  }
});

test("package: the licence is declared and the package stays private", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.equal(pkg.license, "Unlicense");
  assert.equal(pkg.private, true);
});

test("package: tests, CI, local tooling and agent state are not shipped", () => {
  for (const f of files) {
    assert.doesNotMatch(f, /^(test|\.github|\.claude|scripts|node_modules)\//, `${f} should not ship`);
  }
  for (const f of ["uv.lock", "pnpm-lock.yaml", "biome.json", "CLAUDE.md"]) {
    assert.ok(!files.includes(f), `${f} should not ship`);
  }
});

test("package: the bin entry exists, has a shebang, and is executable IN THE PACKAGE (not just this checkout)", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  const bin = pkg.bin?.["cw-cockpit"];
  assert.equal(bin, "bin/cw-cockpit.mjs");
  assert.match(readFileSync(join(ROOT, bin), "utf8"), /^#!\/usr\/bin\/env node\n/);
  // The mode npm will put in the tarball, so a checkout with core.fileMode=false or on a
  // filesystem without an exec bit cannot make this pass or fail by accident.
  const entry = packed.find((f) => f.path === bin);
  assert.ok(entry, `${bin} is not in the pack`);
  assert.ok((entry.mode & 0o111) !== 0, `${bin} would be packed non-executable (mode ${entry.mode.toString(8)})`);
});

test("package: electron is an exact-pinned runtime dependency, and engines.node satisfies Electron's own", () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
  assert.ok(pkg.dependencies?.electron, "electron must be in dependencies, not devDependencies");
  assert.equal(pkg.devDependencies?.electron, undefined);
  assert.match(pkg.dependencies.electron, /^\d+\.\d+\.\d+$/, "electron must be exact-pinned");
  // `npm install` of this package warns (and Electron's install script targets) its own minimum.
  const electronEngine = JSON.parse(readFileSync(join(ROOT, "node_modules", "electron", "package.json"), "utf8"))
    .engines?.node;
  const min = (range) => (/(\d+)\.(\d+)/.exec(range ?? "") ?? []).slice(1, 3).map(Number);
  const [eMajor = 0, eMinor = 0] = min(electronEngine);
  const [pMajor = 0, pMinor = 0] = min(pkg.engines?.node);
  assert.ok(
    pMajor > eMajor || (pMajor === eMajor && pMinor >= eMinor),
    `engines.node ${pkg.engines?.node} is looser than electron's ${electronEngine}: a user on a Node that Electron rejects would get a confusing failure`,
  );
});

test("package: pty_bridge.py parses as Python 3.9 syntax (macOS's system python3)", { skip: pythonMissing() }, () => {
  // A syntax-level guard: `feature_version=(3, 9)` rejects `match` and `except*`, but NOT every 3.10
  // construct (it accepts parenthesised context managers and the walrus). The runtime 3.9 import
  // was verified once in a python:3.9 container; `from __future__ import annotations` is what
  // makes `list[str] | None` importable there, so it is pinned separately in preflight tests.
  execFileSync("python3", [
    "-c",
    "import ast,sys; ast.parse(open(sys.argv[1]).read(), feature_version=(3, 9))",
    join(ROOT, "pty_bridge.py"),
  ]);
});

function pythonMissing() {
  try {
    // feature_version needs Python 3.8+; older interpreters would raise instead of checking.
    execFileSync("python3", ["-c", "import sys; sys.exit(0 if sys.version_info >= (3, 8) else 1)"], {
      stdio: "ignore",
    });
    return false;
  } catch {
    return "python3 3.8+ not available";
  }
}

// ---- a hoisted install, automated ----

const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const addr = s.address();
      if (addr === null || typeof addr === "string") return reject(new Error("no address"));
      s.close(() => resolve(addr.port));
    });
  });

test("package: a hoisted install (dependencies BESIDE the package, not inside it) serves the UI and every asset", async () => {
  // npm/npx/global installs put dependencies next to the package; a fixed `node_modules/...` path
  // inside it would 404 every vendor asset. Copy exactly what npm would ship, symlink the
  // dependencies beside it, and boot the real server from there.
  const base = mkdtempSync(join(tmpdir(), "cockpit-hoist-"));
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let child;
  try {
    const pkgDir = join(base, "node_modules", "cw-cockpit");
    for (const f of files) {
      mkdirSync(dirname(join(pkgDir, f)), { recursive: true });
      copyFileSync(join(ROOT, f), join(pkgDir, f));
    }
    const req = createRequire(join(ROOT, "package.json"));
    for (const dep of [
      "ws",
      "@xterm/xterm",
      "@xterm/addon-fit",
      "@xterm/addon-webgl",
      "@xterm/addon-web-links",
      "marked",
      "sanitize-html",
    ]) {
      const dest = join(base, "node_modules", dep);
      mkdirSync(dirname(dest), { recursive: true });
      symlinkSync(dirname(req.resolve(`${dep}/package.json`)), dest);
    }
    assert.ok(!existsSync(join(pkgDir, "node_modules")), "the package must have no node_modules of its own");

    const port = await freePort();
    const token = "hoisttok";
    child = spawn(process.execPath, [join(pkgDir, "server.mjs")], {
      env: {
        ...process.env,
        PORT: String(port),
        COCKPIT_TOKEN: token,
        COCKPIT_CONFIG: join(base, "config.json"),
        COCKPIT_TMUX_SOCKET: "cw-cockpit-hoist-test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stderr?.on("data", (d) => {
      out += d;
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
      child?.stdout?.on("data", (d) => {
        out += d;
        if (out.includes("listening")) {
          clearTimeout(timer); // an uncleared 8s timer made this file take 8s on every run
          resolve(undefined);
        }
      });
      child?.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early (${code}): ${out}`));
      });
    });

    const get = (path) => fetch(`http://127.0.0.1:${port}${path}${path.includes("?") ? "&" : "?"}t=${token}`);
    const index = await get("/");
    assert.equal(index.status, 200);
    const html = await index.text();
    assert.doesNotMatch(html, /__T__/, "the page's token placeholders must be filled in");
    const urls = [...html.matchAll(/(?:src|href)="(\/[^"?]+)/g)].map((m) => m[1]);
    assert.ok(urls.length >= 4, `expected the page's scripts and styles, found ${urls.join(", ")}`);
    for (const url of [...new Set([...urls, "/vendor/xterm.css"])]) {
      const res = await get(url);
      assert.equal(res.status, 200, `${url} should be served from the hoisted layout`);
      assert.ok((await res.text()).length > 100, `${url} should not be empty`);
    }
    // Every packed front-end module and stylesheet is reachable through the token-path route.
    const frontEnd = files.filter((f) => /^public\/.+\.(js|css)$/.test(f));
    assert.ok(
      frontEnd.some((f) => f.startsWith("public/styles/")),
      "expected public/styles/ to be packed",
    );
    for (const f of frontEnd) {
      const res = await fetch(`http://127.0.0.1:${port}/m/${token}/${f.slice("public/".length)}`);
      assert.equal(res.status, 200, `${f} should be served at /m/<token>/`);
      assert.ok((await res.text()).length > 0, `${f} should not be empty`);
    }
  } finally {
    child?.kill("SIGKILL");
    rmSync(base, { recursive: true, force: true });
  }
});
