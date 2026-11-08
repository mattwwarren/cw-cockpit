import assert from "node:assert/strict";
import { test } from "node:test";
import { layeringViolations } from "../scripts/lib/layering.mjs";

const check = (path, text) => layeringViolations([{ path, text }]);

test("lib importing core fails", () => {
  assert.match(check("public/lib/a.js", 'import { s } from "../core/state.js";')[0], /public\/lib is pure/);
});
test("lib importing lib passes", () => assert.deepEqual(check("public/lib/a.js", 'import { b } from "./b.js";'), []));
test("core importing features fails", () => {
  assert.match(check("public/core/a.js", 'import { t } from "../features/tabs.js";')[0], /public\/core may not import/);
});
test("core importing app.js fails", () => {
  assert.match(check("public/core/a.js", 'import "../app.js";')[0], /nothing may import public\/app\.js/);
});
test("anything importing app.js fails", () => {
  assert.equal(check("public/features/a.js", 'import { x } from "../app.js";').length, 1);
  assert.equal(check("public/config-dialog.js", 'import("./app.js");').length, 1);
});
test("re-exports and dynamic imports are followed", () => {
  assert.equal(check("public/lib/a.js", 'export { s } from "../core/state.js";').length, 1);
  assert.equal(check("public/lib/a.js", 'const m = await import("../core/state.js");').length, 1);
});
test("multi-line imports are followed and report their line", () => {
  assert.match(check("public/lib/a.js", 'import {\n  a,\n  b,\n} from "../core/x.js";')[0], /a\.js:1:/);
});
test("core -> lib, features -> core/lib/features, app -> everything pass", () => {
  assert.deepEqual(check("public/core/a.js", 'import { l } from "../lib/layout.js"; import "./dom.js";'), []);
  assert.deepEqual(
    check(
      "public/features/a.js",
      'import { s } from "../core/state.js"; import { t } from "./tabs.js"; import "../lib/x.js";',
    ),
    [],
  );
  assert.deepEqual(check("public/app.js", 'import "./features/rail.js"; import "./core/dom.js";'), []);
});
test("commented-out imports and bare specifiers are ignored", () => {
  assert.deepEqual(check("public/lib/a.js", '// import { s } from "../core/state.js";\nimport "/vendor/x.js";'), []);
});
