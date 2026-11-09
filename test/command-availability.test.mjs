import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { commandAvailable } from "../launcher.mjs";

test("server command availability resolves relative programs from the project directory", async () => {
  const root = mkdtempSync(join(tmpdir(), "cockpit-command-"));
  const project = join(root, "project");
  const scripts = join(project, "scripts");
  const executable = join(scripts, "start.sh");
  mkdirSync(scripts, { recursive: true });
  writeFileSync(executable, "#!/bin/sh\nexit 0\n");
  chmodSync(executable, 0o755);
  try {
    assert.equal(await commandAvailable(["scripts/start.sh"], { cwd: project }), true);
    assert.equal(await commandAvailable(["scripts/missing.sh"], { cwd: project }), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
