import assert from "node:assert/strict";
import { test } from "node:test";
import { layeringViolations } from "../scripts/lib/layering.mjs";

const check = (path, text) => layeringViolations([{ path, text }]);

test("lib importing core fails", () => {
  assert.match(check("public/lib/a.js", 'import { s } from "../core/state.js";')[0], /public\/lib is pure/);
});
test("lib importing lib passes", () => assert.deepEqual(check("public/lib/a.js", 'import { b } from "./b.js";'), []));
test("core importing features fails", () => {
  assert.match(
    check("public/core/a.js", 'import { t } from "../features/tabs.js";')[0],
    /public\/core may import only/,
  );
});
test("core importing app.js fails", () => {
  assert.match(check("public/core/a.js", 'import "../app.js";')[0], /nothing may import public\/app\.js/);
});
test("core may import only lib and core: anything else under public/ is a violation (D-17)", () => {
  assert.equal(check("public/core/a.js", 'import { d } from "../config-dialog.js";').length, 1);
  assert.equal(check("public/lib/a.js", 'import { d } from "../config-dialog.js";').length, 1);
});
test("anything importing app.js fails", () => {
  assert.equal(check("public/features/a.js", 'import { x } from "../app.js";').length, 1);
  assert.equal(check("public/config-dialog.js", 'import("./app.js");').length, 1);
});
test("re-exports and dynamic imports are followed", () => {
  assert.equal(check("public/lib/a.js", 'export { s } from "../core/state.js";').length, 1);
  assert.equal(check("public/lib/a.js", 'export * from "../core/state.js";').length, 1);
  assert.equal(check("public/lib/a.js", 'const m = await import("../core/state.js");').length, 1);
});
test("multi-line imports are followed and report their line", () => {
  assert.match(check("public/lib/a.js", 'import {\n  a,\n  b,\n} from "../core/x.js";')[0], /a\.js:4:/);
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
test("commented-out imports are ignored", () => {
  assert.deepEqual(
    check("public/lib/a.js", '// import { s } from "../core/state.js";\n/* import "../core/x.js" */'),
    [],
  );
});

// Fail closed: what the check cannot resolve is a violation, not a skip.
test("absolute and bare specifiers fail", () => {
  assert.match(check("public/lib/a.js", 'import "/features/x.js";')[0], /not a relative path/);
  assert.match(check("public/features/a.js", 'import { x } from "lodash";')[0], /not a relative path/);
});
test("a specifier that climbs out of public/ fails", () => {
  assert.match(check("public/lib/a.js", 'import "../../server.mjs";')[0], /climbs out of public\//);
  assert.match(check("public/a.js", 'import "../../../x.js";')[0], /climbs out of public\//);
});
test("a computed dynamic import fails", () => {
  assert.match(check("public/core/a.js", `const m = await import(\`../features/\${x}.js\`);`)[0], /computed specifier/);
  assert.match(check("public/core/a.js", "const m = await import(path);")[0], /computed specifier/);
});
test("strings that look like comment openers do not blind the scanner", () => {
  assert.equal(
    check("public/lib/a.js", 'const g = "a/*";\nimport { s } from "../core/state.js";\nconst h = "*/";').length,
    1,
  );
  assert.equal(check("public/lib/a.js", "const u = 'a//b';\nimport { s } from \"../core/state.js\";").length, 1);
  assert.equal(check("public/lib/a.js", `const t = \`x \${"/*"} y\`;\nimport('../core/state.js');`).length, 1);
  assert.equal(check("public/lib/a.js", "const re = /[/*]/;\nimport('../core/state.js');").length, 1);
});
test("import-looking text inside strings and templates is not an import", () => {
  assert.deepEqual(check("public/lib/a.js", 'const s = "import x from \\"../core/a.js\\"";'), []);
  assert.deepEqual(check("public/lib/a.js", "const s = `import('../core/a.js')`;"), []);
});
