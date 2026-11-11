import assert from "node:assert/strict";
import { test } from "node:test";
import { createTmux, normalizeConfig, RequestError } from "../launcher.mjs";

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
