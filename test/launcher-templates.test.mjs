import assert from "node:assert/strict";
import { test } from "node:test";
import { createTmux, normalizeConfig, RequestError } from "../launcher.mjs";

import { launcherSummaries } from "../launcher-summaries.mjs";

const fakeTmux = () => {
  const calls = [];
  const tmux = createTmux({
    socket: "t-sock",
    conf: "/c/tmux.conf",
    run: async (_file, args) => {
      calls.push(args);
      return { stdout: "", stderr: "" };
    },
  });
  return { calls, tmux };
};

test("tmux.launch substitutes dynamic values as argv text and refuses missing values", async () => {
  const { calls, tmux } = fakeTmux();
  const command = ["cw", "orchestrator-start", "--client={{client}}"];
  await tmux.launch({
    cwd: "/w/x",
    launcher: { id: "orchestrator", label: "Orchestrator", command },
    values: { client: "client with spaces; $(touch nope)" },
  });
  const wrapped = calls[0].slice(calls[0].indexOf("--") + 1);
  assert.deepEqual(wrapped.slice(5), ["cw", "orchestrator-start", "--client=client with spaces; $(touch nope)"]);
  assert.match(wrapped[2], /"\$@"/);

  const invalid = fakeTmux();
  await assert.rejects(
    invalid.tmux.launch({ cwd: "/w/x", launcher: { id: "o", label: "O", command }, values: {} }),
    (err) => err instanceof RequestError && /enter a value for client/.test(err.message),
  );
  await assert.rejects(
    invalid.tmux.launch({ cwd: "/w/x", launcher: { id: "o", label: "O", command }, values: [] }),
    (err) => err instanceof RequestError && /values must be an object/.test(err.message),
  );
  assert.equal(invalid.calls.length, 0, "invalid values are refused before tmux is called");
});

test("normalizeConfig rejects malformed or executable-name placeholders", () => {
  for (const command of [
    ["cw", "{{client"],
    ["{{program}}", "arg"],
  ]) {
    const config = normalizeConfig({ launchers: [{ id: "bad", command }] });
    assert.equal(
      config.launchers.some((launcher) => launcher.id === "bad"),
      false,
    );
    assert.match(config.warnings.join(" "), /placeholder/);
  }
});

test("tmux.launch names the app's LC_CTYPE for the new session, and a launcher's own env wins", async () => {
  const saved = process.env.LC_CTYPE;
  const launch = async (env) => {
    const { calls, tmux } = fakeTmux();
    await tmux.launch({ cwd: "/w/x", launcher: { id: "t", label: "T", command: null, env } });
    return (calls[0] ?? []).filter((a) => String(a).startsWith("LC_CTYPE="));
  };
  try {
    process.env.LC_CTYPE = "en_US.UTF-8";
    assert.deepEqual(await launch(undefined), ["LC_CTYPE=en_US.UTF-8"]);
    assert.deepEqual(await launch({ LC_CTYPE: "C" }), ["LC_CTYPE=C"]);
    delete process.env.LC_CTYPE;
    assert.deepEqual(await launch(undefined), []);
  } finally {
    if (saved === undefined) delete process.env.LC_CTYPE;
    else process.env.LC_CTYPE = saved;
  }
});

test("launcher inputs include env-only names and reuse command values without shell expansion", async () => {
  const launcher = {
    id: "pipeline",
    label: "Pipeline",
    command: ["echo", "{{client}}"],
    env: { CLIENT: "{{client}}", ROUTE: "{{client}}/{{lane}}" },
  };
  const [summary] = await launcherSummaries([launcher]);
  assert.deepEqual(summary.inputs, ["client", "lane"]);
  const { calls, tmux } = fakeTmux();
  const target = { cwd: "/w/x", launcher };
  await assert.rejects(tmux.launch({ ...target, values: { client: "demo" } }), /enter a value for lane/);
  await assert.rejects(tmux.launch({ ...target, values: { client: "demo", lane: "bad;" } }), /separator/);
  assert.equal(calls.length, 0);
  await tmux.launch({ ...target, values: { client: "demo", lane: "a $(id)" } });
  assert.ok(calls[0].includes("CLIENT=demo"));
  assert.ok(calls[0].includes("ROUTE=demo/a $(id)"));
  assert.equal(calls[0].at(-1), "demo");
});

test("login shells accept env inputs and malformed env templates skip the launcher", async () => {
  const launcher = { id: "shell", label: "Shell", command: null, env: { CLIENT: "{{client}}" } };
  const { calls, tmux } = fakeTmux();
  await tmux.launch({ cwd: "/w/x", launcher, values: { client: "demo" } });
  assert.ok(calls[0].includes("CLIENT=demo"));
  const config = normalizeConfig({ launchers: [{ ...launcher, env: { CLIENT: "{{client" } }] });
  assert.match(config.warnings.join(" "), /env.*placeholder/);
  assert.ok(!config.launchers.some((l) => l.id === "shell"));
});
