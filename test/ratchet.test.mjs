import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { ratchetRegressions } from "../scripts/lib/ratchet.mjs";

test("null base (file absent at the merge base) bootstraps", () =>
  assert.deepEqual(ratchetRegressions(null, { "a.js": 900 }), []));
test("an added key fails", () =>
  assert.match(ratchetRegressions({ "a.js": 900 }, { "a.js": 900, "b.js": 500 })[0], /b\.js: new ratchet entry/));
test("a raised count fails", () =>
  assert.match(ratchetRegressions({ "a.js": 900 }, { "a.js": 901 })[0], /raised from 900 to 901/));
test("a lowered count passes", () => assert.deepEqual(ratchetRegressions({ "a.js": 900 }, { "a.js": 800 }), []));
test("an unchanged count passes", () => assert.deepEqual(ratchetRegressions({ "a.js": 900 }, { "a.js": 900 }), []));
test("a removed key passes", () =>
  assert.deepEqual(ratchetRegressions({ "a.js": 900, "b.js": 500 }, { "a.js": 900 }), []));

// ---- check-size-budget.mjs end to end, in throwaway repos ----

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
// Children must not inherit GIT_DIR / GIT_INDEX_FILE (e.g. when run from a git hook).
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: cleanEnv, encoding: "utf8", stdio: "pipe" });

let work;
before(() => {
  work = mkdtempSync(join(tmpdir(), "cockpit-ratchet-"));
});
after(() => rmSync(work, { recursive: true, force: true }));

/** A repo holding the real scripts and `files`, with origin/main pointing at its only commit when asked. */
function repo(name, files, { originMain = true } = {}) {
  const dir = join(work, name);
  mkdirSync(dir, { recursive: true });
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  rmSync(join(dir, "scripts", "size-budget.json")); // the repo's own ratchet is not part of the scenario
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  if (originMain) git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}
const lines = (n) => "x\n".repeat(n);
const runCheck = (dir) =>
  spawnSync(process.execPath, [join(dir, "scripts", "check-size-budget.mjs")], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv,
  });
const setRatchet = (dir, entries) =>
  writeFileSync(join(dir, "scripts", "size-budget.json"), `${JSON.stringify(entries)}\n`);

test("size check: no origin/main means exit 2, never a pass", () => {
  const dir = repo("no-origin", { "scripts/size-budget.json": "{}\n" }, { originMain: false });
  const r = runCheck(dir);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /cannot find the merge base .*fetch origin\/main/);
});

test("size check: ratchet file absent at the merge base bootstraps", () => {
  const dir = repo("bootstrap", { "big.js": lines(500) });
  setRatchet(dir, { "big.js": 500 });
  const r = runCheck(dir);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /size budget: \d+ files OK/);
});

test("size check: adding a ratchet entry that did not exist at the base fails", () => {
  const dir = repo("added", { "scripts/size-budget.json": "{}\n", "big.js": lines(500) });
  setRatchet(dir, { "big.js": 500 });
  const r = runCheck(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /big\.js: new ratchet entry/);
});

test("size check: raising a ratchet count to cover growth fails", () => {
  const dir = repo("raised", { "scripts/size-budget.json": '{"big.js":500}\n', "big.js": lines(500) });
  writeFileSync(join(dir, "big.js"), lines(510));
  setRatchet(dir, { "big.js": 510 });
  const r = runCheck(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /ratchet raised from 500 to 510/);
});

test("size check: shrinking a file and lowering its entry passes", () => {
  const dir = repo("shrunk", { "scripts/size-budget.json": '{"big.js":500}\n', "big.js": lines(500) });
  writeFileSync(join(dir, "big.js"), lines(450));
  setRatchet(dir, { "big.js": 450 });
  assert.equal(runCheck(dir).status, 0);
});
