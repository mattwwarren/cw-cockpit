import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { RequestError } from "../launcher.mjs";
import { planResume, resumeArgv, resumeDir } from "../resume-plan.mjs";

const LINK = { sessionId: "00000000-0000-4000-8000-000000000001", cwd: "/w/proj" };

test("resumeArgv resumes the conversation and drops worktree and conversation-picking flags", () => {
  assert.deepEqual(resumeArgv(["claude"], LINK), ["claude", "--resume", LINK.sessionId]);
  assert.deepEqual(resumeArgv(["claude", "-w", "--permission-mode", "auto"], LINK), [
    "claude",
    "--permission-mode",
    "auto",
    "--resume",
    LINK.sessionId,
  ]);
  assert.deepEqual(resumeArgv(["claude", "--worktree", "named", "--model", "opus"], LINK), [
    "claude",
    "--model",
    "opus",
    "--resume",
    LINK.sessionId,
  ]);
  assert.deepEqual(resumeArgv(["claude", "--worktree=x", "-c", "--session-id", "abc", "-r"], LINK), [
    "claude",
    "--resume",
    LINK.sessionId,
  ]);
});

test("resumeArgv starts a terminal with no recorded conversation exactly as configured", () => {
  assert.deepEqual(resumeArgv(["claude", "-w"], null), ["claude", "-w"]);
  assert.equal(resumeArgv(null, null), null);
});

test("resumeArgv resumes Claude started by hand in a shell, and never adds --resume to another program", () => {
  assert.deepEqual(resumeArgv(null, LINK), ["claude", "--resume", LINK.sessionId]);
  assert.deepEqual(resumeArgv(["/usr/local/bin/claude", "-w"], LINK), [
    "/usr/local/bin/claude",
    "--resume",
    LINK.sessionId,
  ]);
  assert.deepEqual(
    resumeArgv(["codex", "-w", "-c"], LINK),
    ["codex", "-w", "-c"],
    "a Claude run inside codex is codex's",
  );
});

const base = realpathSync(mkdtempSync(join(tmpdir(), "resume-plan-")));
after(() => rmSync(base, { recursive: true, force: true }));
const root = join(base, "workspace");
const proj = join(root, "proj");
const worktree = join(proj, ".claude", "worktrees", "wt");
const outside = join(base, "outside");
mkdirSync(worktree, { recursive: true });
mkdirSync(outside);
symlinkSync(outside, join(root, "sneaky"));

test("resumeDir takes the first candidate still inside the root", async () => {
  assert.equal(await resumeDir(root, [worktree, proj]), worktree);
  assert.equal(await resumeDir(root, [join(proj, "gone"), proj]), proj, "a removed worktree falls back");
  assert.equal(await resumeDir(root, [outside, proj]), proj, "a directory outside the root is never used");
  assert.equal(await resumeDir(root, [join(root, "sneaky"), proj]), proj, "nor a symlink that points out");
});

test("resumeDir refuses when every candidate is gone", async () => {
  await assert.rejects(
    resumeDir(root, [join(proj, "gone"), join(root, "also-gone")]),
    (err) => err instanceof RequestError && err.status === 404 && /no longer exists/.test(err.message),
  );
});

/** @param {Partial<import("../session-records.mjs").SessionRecord>} over */
const record = (over = {}) => ({
  dir: proj,
  label: "Claude · proj",
  launcher: "claude",
  claude: { sessionId: LINK.sessionId, cwd: worktree },
  claudeSeen: 0,
  seen: 0,
  ...over,
});
const cfg = {
  root,
  launchers: [
    { id: "claude", label: "Claude", command: ["claude", "-w"] },
    { id: "terminal", label: "Terminal", command: null },
    { id: "ask", label: "Ask", command: ["sh", "{{client}}"] },
  ],
};

test("planResume runs the launcher's resume command in the conversation's worktree", async () => {
  const plan = await planResume(record(), cfg);
  assert.equal(plan.cwd, worktree);
  assert.deepEqual(plan.launcher.command, ["claude", "--resume", LINK.sessionId]);
  assert.equal(plan.launcher.id, "claude");
  const plain = await planResume(record({ launcher: "terminal", claude: null }), cfg);
  assert.equal(plain.cwd, proj);
  assert.equal(plain.launcher.command, null);
});

test("planResume refuses a launcher that is gone or that asks for values", async () => {
  await assert.rejects(planResume(record({ launcher: "removed" }), cfg), /no longer configured/);
  await assert.rejects(planResume(record({ launcher: "ask" }), cfg), /asks for values/);
});
