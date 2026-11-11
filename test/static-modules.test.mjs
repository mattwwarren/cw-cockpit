// The token-prefixed route that serves front-end modules and styles: /m/<token>/<path under public/>.
// The token is in the PATH (not the query) so relative ES-module imports inherit it. Boots the real
// server from a temp copy of the app so the symlink-escape case can be built without touching the
// working tree (the package test packs `public/` concurrently).

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = randomBytes(8).toString("hex");

/** @type {string} */
let tmp;
/** @type {number} */
let port;
/** @type {import("node:child_process").ChildProcess | undefined} */
let child;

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

/** @param {string} path */
const get = (path) => fetch(`http://127.0.0.1:${port}${path}`);

/**
 * The status for a literal request path. fetch() normalises "/../" and "%2e%2e" before sending, so
 * traversal has to be sent raw.
 * @param {string} path
 * @returns {Promise<number | undefined>}
 */
const rawStatus = (path) =>
  new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method: "GET" }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });

before(async () => {
  tmp = mkdtempSync(join(tmpdir(), "cockpit-static-"));
  const app = join(tmp, "app");
  cpSync(ROOT, app, {
    recursive: true,
    // Everything the server needs to boot, nothing it does not (and no node_modules: linked below).
    filter: (src) =>
      !/^(node_modules|\.git|\.claude|\.superpowers|\.venv|test|docs|scripts)(\/|$)/.test(relative(ROOT, src)),
  });
  symlinkSync(join(ROOT, "node_modules"), join(app, "node_modules"));
  writeFileSync(join(tmp, "secret.js"), "export const secret = 1;\n");
  symlinkSync(join(tmp, "secret.js"), join(app, "public", "escape-link.js"));
  assert.ok(readdirSync(join(app, "public")).includes("escape-link.js"));

  port = await freePort();
  child = spawn(process.execPath, [join(app, "server.mjs")], {
    env: {
      ...process.env,
      PORT: String(port),
      COCKPIT_TOKEN: TOKEN,
      COCKPIT_CONFIG: join(tmp, "config.json"),
      COCKPIT_SERVER_CONFIG: join(tmp, "servers.json"),
      COCKPIT_TMUX_SOCKET: `cw-cockpit-static-${randomBytes(3).toString("hex")}`,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`server did not start: ${out}`)), 8000);
    child?.stderr?.on("data", (d) => {
      out += d;
    });
    child?.stdout?.on("data", (d) => {
      out += d;
      if (out.includes("listening")) {
        clearTimeout(timer);
        resolve(undefined);
      }
    });
    child?.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`server exited early (${code}): ${out}`));
    });
  });
});

after(() => {
  child?.kill("SIGKILL");
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test("static modules: a module and a stylesheet are served with the right type and hardening headers", async () => {
  const mod = await get(`/m/${TOKEN}/app.js`);
  assert.equal(mod.status, 200);
  assert.match(mod.headers.get("content-type") ?? "", /javascript/);
  assert.equal(mod.headers.get("x-content-type-options"), "nosniff");
  assert.equal(mod.headers.get("referrer-policy"), "no-referrer");
  assert.equal(mod.headers.get("cache-control"), "no-store");
  assert.ok((await mod.text()).length > 100);

  const css = await get(`/m/${TOKEN}/styles/tokens.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type") ?? "", /text\/css/);
  assert.match(await css.text(), /--on-accent/);
});

test("static modules: the bundled font is served as font/woff2, byte for byte, behind the same token", async () => {
  const font = await get(`/m/${TOKEN}/fonts/monaspace-neon-var.woff2`);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("content-type"), "font/woff2");
  assert.equal(font.headers.get("x-content-type-options"), "nosniff");
  const served = Buffer.from(await font.arrayBuffer());
  // woff2's magic number, and exactly the file in the repo (served unmodified: the OFL's reserved
  // font name forbids shipping a changed copy under the same name).
  assert.equal(served.subarray(0, 4).toString("latin1"), "wOF2");
  assert.ok(served.equals(readFileSync(join(ROOT, "public", "fonts", "monaspace-neon-var.woff2"))));
  assert.equal((await get(`/m/nope/fonts/monaspace-neon-var.woff2`)).status, 403);
  // Only the types in the allowlist: the license text beside it is not a module.
  assert.equal((await get(`/m/${TOKEN}/fonts/LICENSE-Monaspace.txt`)).status, 404);
});

test("static modules: the token must be right, and is checked before anything is read", async () => {
  assert.equal((await get(`/m/nope/app.js`)).status, 403);
  assert.equal((await get(`/m/nope/does-not-exist.js`)).status, 403);
  assert.equal((await get(`/m/${TOKEN}x/app.js`)).status, 403);
  assert.equal((await get(`/m//app.js`)).status, 403);
});

test("static modules: a foreign Host header is refused even with the right token", async () => {
  const status = await new Promise((resolve, reject) => {
    const req = request(
      { host: "127.0.0.1", port, path: `/m/${TOKEN}/app.js`, headers: { host: "evil.example" } },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on("error", reject);
    req.end();
  });
  assert.equal(status, 403);
});

test("static modules: a traversal to a real .js file outside public/ is refused by the containment check", async () => {
  // These reach the realpath containment check: the target exists and has a served extension, so
  // only `startsWith(publicDir + sep)` stands between the request and the file. (The `.mjs` targets
  // below are 404 by extension alone and prove nothing about containment.)
  const outside = "node_modules/ws/index.js";
  assert.ok(existsSync(join(tmp, "app", outside)), "the traversal target exists in the temp app");
  for (const p of [
    `/m/${TOKEN}/../${outside}`,
    `/m/${TOKEN}/%2e%2e/${outside}`,
    `/m/${TOKEN}/%2E%2E/${outside}`,
    `/m/${TOKEN}/styles/../../${outside}`,
    `/m/${TOKEN}/..%2f${outside}`,
  ]) {
    assert.equal(await rawStatus(p), 404, p);
  }
});

test("static modules: a symlink inside public/ to a .js file outside it is refused", async () => {
  assert.ok(lstatSync(join(tmp, "app", "public", "escape-link.js")).isSymbolicLink());
  assert.equal(await rawStatus(`/m/${TOKEN}/escape-link.js`), 404);
});

test("static modules: traversal, symlink escapes and non-module types are 404", async () => {
  for (const p of [`/m/${TOKEN}/../server.mjs`, `/m/${TOKEN}/%2e%2e/server.mjs`, `/m/${TOKEN}/%252e%252e/server.mjs`]) {
    assert.equal(await rawStatus(p), 404, p);
  }
  assert.equal(await rawStatus(`/m/${TOKEN}/%00.js`), 404, "NUL byte");
  assert.equal(await rawStatus(`/m/${TOKEN}/%E0%A4%A.js`), 404, "malformed escape");
  assert.equal(await rawStatus(`/m/${TOKEN}/escape-link.js`), 404, "symlink out of public/");
  assert.equal((await get(`/m/${TOKEN}/index.html`)).status, 404);
  assert.equal((await get(`/m/${TOKEN}/globals.d.ts`)).status, 404);
  assert.equal((await get(`/m/${TOKEN}/styles`)).status, 404, "a directory");
  assert.equal((await get(`/m/${TOKEN}/missing.js`)).status, 404);
});

test("static modules: the page links its stylesheets through the token path and carries no inline style", async () => {
  const html = await (await get(`/?t=${TOKEN}`)).text();
  assert.ok(html.includes(`/m/${TOKEN}/styles/tokens.css`));
  assert.ok(!html.includes("<style"));
  assert.ok(!html.includes("__T__"));
  // Cascade order: tokens, then base, then components.
  const hrefs = [...html.matchAll(/href="\/m\/[^/]+\/(styles\/[^"]+)"/g)].map((m) => m[1]);
  assert.equal(hrefs[0], "styles/tokens.css");
  assert.equal(hrefs[1], "styles/base.css");
  for (const href of hrefs) assert.equal((await get(`/m/${TOKEN}/${href}`)).status, 200, href);
});
