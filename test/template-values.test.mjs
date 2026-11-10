import assert from "node:assert/strict";
import { test } from "node:test";
import { fillTemplate, templateNames } from "../public/lib/template-values.js";

test("template names preserve first-use order and ignore repeats", () => {
  assert.deepEqual(templateNames(["cw", "--client={{client}}", "{{lane}}", "{{client}}"]), ["client", "lane"]);
});

test("template placeholders are allowed only in arguments and must be well formed", () => {
  assert.throws(() => templateNames(["{{program}}", "arg"]), /program/);
  assert.throws(() => templateNames(["cw", "{{client"]), /unfinished or invalid/);
  assert.throws(() => templateNames(["cw", "{{Client}}"]), /unfinished or invalid/);
});

test("values replace placeholders inside existing argv entries without shell parsing", () => {
  assert.deepEqual(
    fillTemplate(["cw", "orchestrator-start", "--client={{client}}", "{{extra}}"], {
      client: "client with spaces; $(touch nope)",
      extra: "two words",
    }),
    ["cw", "orchestrator-start", "--client=client with spaces; $(touch nope)", "two words"],
  );
});

test("missing, blank, extra, oversized, and NUL values are refused", () => {
  const command = ["cw", "--client", "{{client}}"];
  assert.throws(() => fillTemplate(command, {}), /enter a value for client/);
  assert.throws(() => fillTemplate(command, { client: "  " }), /enter a value for client/);
  assert.throws(() => fillTemplate(command, { client: "acme", other: "x" }), /unexpected template value/);
  assert.throws(() => fillTemplate(command, { client: "x".repeat(4097) }), /longer than 4096/);
  assert.throws(() => fillTemplate(command, { client: "x\u0000y" }), /NUL/);
  assert.throws(() => fillTemplate(command, { client: "value;" }), /command separator/);
  assert.throws(() => fillTemplate(command, []), /template values must be an object/);
  assert.throws(() => fillTemplate(null, { client: "acme" }), /does not accept template values/);
});
