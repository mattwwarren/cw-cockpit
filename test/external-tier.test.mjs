import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { externalTierProblems } from "../scripts/lib/external-tier.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const TIER = "test/external/*.external.mjs";
const EXTERNAL = "test/external/x.external.mjs";

const baseline = () => ({
  files: {
    [EXTERNAL]: 'import "../e2e/harness.mjs";\nimport { p } from "../../preflight.mjs";\nimport "node:fs";',
    "test/a.test.mjs": 'import "../preflight.mjs";',
    "test/e2e/a.e2e.mjs": 'import "./harness.mjs";',
    "test/e2e/harness.mjs": "",
    "test/e2e/a11y-kit.mjs": "",
    "test/e2e/axe.mjs": "",
    "scripts/lib/thing.mjs": "",
    "preflight.mjs": "export const p = 1;",
  },
  scripts: {
    test: "node --test test/*.test.mjs",
    "test:e2e": "node --test --test-concurrency=1 test/e2e/*.e2e.mjs",
    "test:external": `node --test --test-concurrency=1 ${TIER}`,
  },
  gate: [
    "#!/usr/bin/env bash",
    "# pnpm test:external and node --test are only mentioned here; it's a comment",
    "printf 'run: pnpm test:external; node --test test/external/\\n' >&2",
    'run() { "$@"; }',
    'run "install" pnpm install --frozen-lockfile',
    'run "tests (unit; all)" pnpm test',
    'run "e2e" pnpm test:e2e',
  ],
});

/**
 * Problems of the baseline after `mutate` has changed it.
 * @param {(tree: ReturnType<typeof baseline>) => void} [mutate]
 */
function problems(mutate) {
  const tree = baseline();
  mutate?.(tree);
  const files = Object.entries(tree.files).map(([path, text]) => ({ path, text }));
  return externalTierProblems({ files, scripts: tree.scripts, gateScript: tree.gate.join("\n") });
}

const fails = (mutate, pattern) => {
  const found = problems(mutate);
  assert.ok(
    found.some((p) => pattern.test(p)),
    `expected ${pattern}, got ${JSON.stringify(found)}`,
  );
};
const gateLine = (line) => (tree) => tree.gate.push(line);
const unitScript = (command) => (tree) => {
  tree.scripts.test = command;
};
const addFile = (path, text) => (tree) => {
  tree.files[path] = text;
};

const RUNS_TIER = /the gate runs the external tier/;
const UNVERIFIABLE = /cannot verify what the gate runs/;

test("the clean baseline passes", () => assert.deepEqual(problems(), []));

// Direction A: the gate would run external files.
test("a unit glob widened to ** cannot be verified", () => {
  fails(unitScript("node --test test/**/*.mjs"), UNVERIFIABLE);
});
test("a * directory, braces, a bare directory and bare node --test cannot be verified", () => {
  for (const command of [
    "node --test test/*/*.mjs",
    "node --test test/{a,external}.mjs",
    "node --test test",
    "node --test",
    "node --test ../*.mjs",
  ]) {
    fails(unitScript(command), UNVERIFIABLE);
  }
});
test("a widening to test/*.mjs passes: it cannot reach the subfolder", () => {
  assert.deepEqual(problems(unitScript("node --test test/*.mjs")), []);
});
test("the e2e script pointed at the tier fails", () => {
  fails((t) => {
    t.scripts["test:e2e"] = `node --test ${TIER}`;
  }, RUNS_TIER);
});
test("a path that climbs back into the tier fails", () => {
  fails(unitScript("node --test test/e2e/../external/*.external.mjs"), RUNS_TIER);
  fails(unitScript("node --test ./test/e2e/../external/x.external.mjs"), RUNS_TIER);
});
test("the gate calling test:external in any form fails", () => {
  for (const line of [
    "pnpm test:external",
    'run "x" pnpm test:external',
    "npm run test:external",
    "pnpm --silent test:external",
    "pnpm run -s test:external",
    "node --run test:external",
    "xvfb-run pnpm test:external",
    "true && FOO=1 pnpm test:external",
    "(pnpm test:external)",
    "if ! pnpm test:external; then exit 1; fi",
    `node ${EXTERNAL}`,
    "cd test/external",
    "echo start & pnpm test:external",
  ]) {
    fails(gateLine(line), RUNS_TIER);
  }
});
test("a script chaining pnpm test:external fails", () => {
  fails(unitScript("node --test test/*.test.mjs && pnpm test:external"), RUNS_TIER);
});
test("arguments forwarded to a followed script cannot be verified", () => {
  for (const line of [
    'pnpm test "test/**/*.mjs"',
    "pnpm run test test/*/*.mjs",
    "pnpm run test -- test/*/*.mjs",
    'npm test -- "test/**/*.mjs"',
    'pnpm test >log "test/**/*.mjs"',
    'pnpm test > log "test/**/*.mjs"',
  ]) {
    fails(gateLine(line), UNVERIFIABLE);
  }
  fails((t) => {
    t.scripts.wide = 'pnpm test "test/**/*.mjs"';
    t.gate.push("pnpm wide");
  }, UNVERIFIABLE);
});
test("redirections after a script name are not arguments", () => {
  for (const line of [
    "pnpm test >/dev/null 2>&1",
    "pnpm test > log 2>> errors",
    "pnpm run test &>log",
    "pnpm test < input >&2",
  ]) {
    assert.deepEqual(problems(gateLine(line)), [], line);
  }
});
test("a command substitution the parser reads as text cannot be verified", () => {
  for (const line of [
    'x="$(pnpm test:external)"',
    "x=`pnpm test:external`",
    'x="`npm test`"',
    'echo "$(pnpm test:external)"',
    'x="$(cd "a" && pnpm test)"',
    "echo `node --test`",
    'x="$(cd "$(dirname "$0")/.." && pnpm test:external)"',
    'x="$(grep -E "a|b" f; pnpm test:external)"',
    'x="$(echo ";" && node --test)"',
    'x="$(sed "s/(a)/b/" f && pnpm test:external)"',
    'x="$(grep " #" f; pnpm test:external)"',
    'echo "$(echo "(" && pnpm test:external)"',
    'x="$(echo "(" &&\n  pnpm test:external)"',
    'x="$(echo ")"\n  pnpm test:external)"',
  ]) {
    fails(gateLine(line), UNVERIFIABLE);
  }
});
test("substitutions naming no runner, and quoted or escaped ones, pass", () => {
  for (const line of [
    'cd "$(dirname "$0")/.."',
    'x="$(dirname "$0")/node_modules"',
    "x=`date`",
    "printf 'run $(pnpm test:external) or `node --test`\\n'",
    'echo "run \\`pnpm test\\` or \\$(npm test)"',
  ]) {
    assert.deepEqual(problems(gateLine(line)), [], line);
  }
});
test("pre, post and install lifecycle scripts are followed", () => {
  for (const name of ["pretest", "posttest", "prepare", "postinstall"]) {
    fails((t) => {
      t.scripts[name] = "pnpm test:external";
    }, RUNS_TIER);
  }
});
test("pnpm exec, npm exec and a wrapper are followed into node --test", () => {
  fails(gateLine(`pnpm exec node --test ${EXTERNAL}`), RUNS_TIER);
  fails(gateLine("npm exec node --test"), UNVERIFIABLE);
  fails(gateLine("uv run node --test"), UNVERIFIABLE);
  fails((t) => {
    t.scripts.wide = "node --test";
    t.gate.push("xvfb-run pnpm wide");
  }, UNVERIFIABLE);
});
test("a continued line is read as one command", () => {
  fails(gateLine("node --test \\\n  test/**/*.mjs"), UNVERIFIABLE);
  assert.deepEqual(problems(gateLine("node --test \\\n  test/*.test.mjs")), []);
});
test("a comment ending in a backslash does not swallow the next command", () => {
  fails(gateLine("# note \\\npnpm test:external"), RUNS_TIER);
});
test("an inline comment is not a command", () => {
  assert.deepEqual(problems(gateLine("true # pnpm test:external")), []);
});
test("a pnpm, npm or node form the parser does not know cannot be verified", () => {
  for (const line of [
    "pnpm -s test",
    "pnpm run -s test",
    "pnpm exec -c 'node --test'",
    "pnpm t",
    "npm run-script test",
    "npm run missing",
    "node --run test",
    "pnpm exec",
  ]) {
    fails(gateLine(line), UNVERIFIABLE);
  }
});
test("an unterminated quote cannot be verified", () => {
  fails(gateLine("printf 'oops"), UNVERIFIABLE);
});
test("command -v and for loops name tools without running them", () => {
  assert.deepEqual(problems(gateLine("command -v pnpm >/dev/null 2>&1")), []);
  assert.deepEqual(problems(gateLine("for tool in pnpm uv; do true; done")), []);
});
test("printed, escaped and quoted text is not run", () => {
  for (const line of [
    "echo pnpm test:external",
    "LANG=C echo pnpm test:external",
    "if ! echo pnpm test:external; then true; fi",
    'echo "a; pnpm test:external"',
    'run "x" echo pnpm test:external',
  ]) {
    assert.deepEqual(problems(gateLine(line)), [], line);
  }
});
test("an escaped separator does not start a new command", () => {
  assert.deepEqual(problems(gateLine("echo a\\; pnpm test:external")), []);
});
test("a target that matches no external file passes", () => {
  for (const command of [
    "node --test a-directory-with-a-long-name/*.mjs",
    "node --test test/e2e/../external/*.spec.mjs",
  ]) {
    assert.deepEqual(problems(unitScript(command)), [], command);
  }
});
test("pnpm run <script> is followed like pnpm <script>", () => {
  assert.deepEqual(problems(gateLine("pnpm run test")), []);
});
test("a script that calls itself is followed once", () => {
  assert.deepEqual(
    problems((t) => {
      t.scripts.loop = "pnpm loop";
      t.gate.push("pnpm loop");
    }),
    [],
  );
});
test("a gate file importing an external file fails", () => {
  fails(addFile("test/b.test.mjs", 'import "./external/x.external.mjs";'), /b\.test\.mjs:1: imports test\/external/);
});

// Direction B: an external file reaches the gate-only kit.
test("direct imports of each part of the gate-only kit fail", () => {
  for (const specifier of ["../e2e/axe.mjs", "../e2e/a11y-kit.mjs", "../a.test.mjs", "../e2e/a.e2e.mjs"]) {
    fails(addFile(EXTERNAL, `import "${specifier}";`), /reaches the gate-only kit/);
  }
  fails(addFile(EXTERNAL, 'import "../../scripts/lib/thing.mjs";'), /reaches the gate-only kit/);
});
test("a transitive import through a helper fails and names the chain", () => {
  fails((t) => {
    t.files[EXTERNAL] = 'import "./helper.mjs";';
    t.files["test/external/helper.mjs"] = 'import "../e2e/harness.mjs";';
    t.files["test/e2e/harness.mjs"] = 'export * from "./axe.mjs";';
  }, /x\.external\.mjs -> test\/external\/helper\.mjs -> test\/e2e\/harness\.mjs -> test\/e2e\/axe\.mjs/);
});
test("a computed import in the closure fails", () => {
  fails(addFile("test/e2e/harness.mjs", "await import(name);"), /computed import/);
});
test("an import cycle in the closure ends", () => {
  assert.deepEqual(problems(addFile("preflight.mjs", 'import "./preflight.mjs";\nexport const p = 1;')), []);
});

test("a bare specifier and a missing file are not followed", () => {
  assert.deepEqual(problems(addFile("test/c.test.mjs", 'import "external/pkg";')), []);
  assert.deepEqual(problems(addFile(EXTERNAL, 'import "./missing.mjs";')), []);
});

// Layout, and failing closed.
test("a helper alone does not make a tier", () => {
  fails((t) => {
    delete t.files[EXTERNAL];
    t.files["test/external/helper.mjs"] = "";
  }, /no external test files/);
});
test("an external file outside test/external/ fails, at the root of test or nested", () => {
  for (const path of ["test/y.external.mjs", "test/external/deep/y.external.mjs"]) {
    fails(addFile(path, ""), /belongs directly in test\/external\//);
  }
});
test("a .test.mjs or .e2e.mjs file under test/external/ fails", () => {
  for (const path of ["test/external/x.test.mjs", "test/external/deep/x.e2e.mjs"]) {
    fails(addFile(path, ""), /would never run/);
  }
});
test("an empty tier fails", () => {
  fails((t) => {
    delete t.files[EXTERNAL];
  }, /no external test files/);
});
test("a gate with no node --test fails", () => {
  fails((t) => {
    t.gate = ['run "x" true'];
  }, /no node --test/);
});
test("test:external missing or widened fails", () => {
  const wrong = /"test:external" must run exactly/;
  fails((t) => {
    delete t.scripts["test:external"];
  }, wrong);
  for (const command of ["node --test test/*.mjs", `node --test ${TIER} test/a.test.mjs`, `echo ${TIER}`]) {
    fails((t) => {
      t.scripts["test:external"] = command;
    }, wrong);
  }
});
test("a renamed gate-only file is a stale entry", () => {
  for (const path of ["test/e2e/axe.mjs", "test/e2e/a11y-kit.mjs"]) {
    fails((t) => {
      delete t.files[path];
    }, /stale gate-only entry/);
  }
});

// The real repository.
test("the check passes on this repository", () => {
  const r = spawnSync(process.execPath, ["scripts/check-external-tier.mjs"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^external tier: /);
});
/** A throwaway git repository holding a copy of scripts/, removed after the test. */
function scratchRepo(t) {
  const dir = mkdtempSync(join(tmpdir(), "cockpit-external-tier-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(join(ROOT, "scripts"), join(dir, "scripts"), { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
  execFileSync("git", ["init", "-q"], { cwd: dir, env });
  const write = (name, text) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  const check = () =>
    spawnSync(process.execPath, ["scripts/check-external-tier.mjs"], { cwd: dir, env, encoding: "utf8" });
  return { dir, env, write, check };
}

test("the check cannot run, and never passes, without something to read", (t) => {
  const { write, check } = scratchRepo(t);
  const cannotRun = (message) => {
    const r = check();
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, message);
  };
  cannotRun(/cannot read what the gate runs/);
  write("package.json", "{}");
  cannotRun(/is empty/);
  write("package.json", '{"scripts": {}}');
  write("scripts/ci-local.sh", "\n");
  cannotRun(/is empty/);
  write(".gitignore", "*\n");
  cannotRun(/no JavaScript files found/);
});
test("the check reads every .mjs, .js and .cjs file, and no other", (t) => {
  const { dir, env, write, check } = scratchRepo(t);
  const tree = baseline();
  for (const [path, text] of Object.entries(tree.files)) write(path, text);
  write("package.json", JSON.stringify({ scripts: tree.scripts }));
  write("scripts/ci-local.sh", tree.gate.join("\n"));
  write("notes.md", 'import "./test/external/x.external.mjs";');
  execFileSync("git", ["add", "-A"], { cwd: dir, env });
  assert.equal(check().status, 0, check().stderr);
  for (const name of ["late.js", "late.cjs"]) {
    write(name, 'import "./test/external/x.external.mjs";');
    assert.match(check().stderr, new RegExp(`${name}:1: imports test/external`));
    rmSync(join(dir, name));
  }
});
test("the merge gate runs the check", () => {
  assert.match(readFileSync(join(ROOT, "scripts/ci-local.sh"), "utf8"), /node scripts\/check-external-tier\.mjs$/m);
});
