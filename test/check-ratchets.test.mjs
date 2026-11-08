// scripts/check-ratchets.mjs end to end, in throwaway repos: the axe allowlist may only shrink
// relative to the merge base.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { allowKey, allowRatchet } from "../scripts/lib/axe-allowlist.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWLIST = "test/e2e/axe-allowlist.json";
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
const git = (cwd, ...args) => execFileSync("git", args, { cwd, env: cleanEnv, encoding: "utf8", stdio: "pipe" });
const A = { label: "main", id: "color-contrast", target: ".a" };
const B = { label: "main", id: "label", target: ".b" };

let work;
before(() => {
  work = mkdtempSync(join(tmpdir(), "cockpit-check-ratchets-"));
});
after(() => rmSync(work, { recursive: true, force: true }));

/** A repo with the real scripts, the allowlist `atBase` committed as origin/main (or absent when null). */
function repo(name, atBase, { originMain = true } = {}) {
  const dir = join(work, name);
  mkdirSync(join(dir, "test", "e2e"), { recursive: true });
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  if (atBase !== null) writeFileSync(join(dir, ALLOWLIST), JSON.stringify(atBase));
  git(dir, "init", "-q", "-b", "main");
  git(dir, "add", "-A");
  git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "base");
  if (originMain) git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  return dir;
}
const setAllowlist = (dir, entries) => writeFileSync(join(dir, ALLOWLIST), JSON.stringify(entries));
const run = (dir) =>
  spawnSync(process.execPath, [join(dir, "scripts", "check-ratchets.mjs")], {
    cwd: dir,
    encoding: "utf8",
    env: cleanEnv,
  });

test("allowlist entries are keyed label|id|target, one each", () => {
  assert.equal(allowKey(A), "main|color-contrast|.a");
  assert.deepEqual(allowRatchet([A, B]), { "main|color-contrast|.a": 1, "main|label|.b": 1 });
});

test("ratchets: no origin/main means exit 2, never a pass", () => {
  const r = run(repo("no-origin", [A], { originMain: false }));
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /cannot find the merge base .*fetch origin\/main/);
});

test("ratchets: an allowlist absent at the merge base bootstraps", () => {
  const dir = repo("bootstrap", null);
  setAllowlist(dir, [A, B]);
  assert.equal(run(dir).status, 0);
});

test("ratchets: recording a new violation fails", () => {
  const dir = repo("added", [A]);
  setAllowlist(dir, [A, B]);
  const r = run(dir);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /main\|label\|\.b: new ratchet entry/);
});

test("ratchets: removing an entry passes", () => {
  const dir = repo("removed", [A, B]);
  setAllowlist(dir, [A]);
  assert.equal(run(dir).status, 0);
});

test("ratchets: an unreadable allowlist means exit 2", () => {
  const dir = repo("broken", [A]);
  writeFileSync(join(dir, ALLOWLIST), "{not json");
  assert.equal(run(dir).status, 2);
});
