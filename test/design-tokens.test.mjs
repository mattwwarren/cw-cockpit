import assert from "node:assert/strict";
import { test } from "node:test";
import { tokenViolations } from "../scripts/lib/design-tokens.mjs";

const css = (text, path = "public/styles/x.css") => tokenViolations([{ path, text }]);
const js = (text, path = "public/features/x.js") => tokenViolations([{ path, text }]);

test("tokens.css may hold raw values", () =>
  assert.deepEqual(css(":root{--a:#fff;--z:5}", "public/styles/tokens.css"), []));
test("hex colour in a component stylesheet fails", () => assert.equal(css(".a{color:#fff}").length, 1));
test("rgba() fails", () => assert.equal(css(".a{box-shadow:0 0 0 rgba(0,0,0,.2)}").length, 1));
test("hsl() fails", () => assert.equal(css(".a{color:hsl(0 0% 0%)}").length, 1));
test("named white/black fails", () => assert.equal(css(".a{color:white}").length, 1));
test("raw font-size px fails", () => assert.equal(css(".a{font-size:13px}").length, 1));
test("raw px inside font shorthand fails", () => assert.equal(css(".a{font:600 11px/1 monospace}").length, 1));
test("raw z-index fails", () => assert.equal(css(".a{z-index:20}").length, 1));
test("var() and color-mix with vars pass", () =>
  assert.deepEqual(
    css(
      ".a{color:var(--fg);background:color-mix(in srgb,var(--accent) 10%,transparent);font:var(--font-meta)/1 monospace;z-index:var(--z-menu)}",
    ),
    [],
  ));
test("id selectors that look like hex are not colours", () => assert.deepEqual(css("#add,#cafe{color:var(--fg)}"), []));
test("hex colour string in JS fails", () => assert.equal(js('const c = "#19191d";').length, 1));
test("element.style colour write in JS fails", () => assert.equal(js("el.style.color = x;").length, 1));
test("element.style geometry write passes", () =>
  assert.deepEqual(js("el.style.left = x + 'px'; el.style.flexBasis = '50%'; el.style.setProperty('--w', w);"), []));
test("style.setProperty on a non-custom property fails", () =>
  assert.equal(js("el.style.setProperty('color', c)").length, 1));
test("inline style attribute in HTML fails", () =>
  assert.equal(css('<div style="color:red">', "public/index.html").length, 1));
test("modern colour functions fail", () => {
  for (const v of ["oklch(70% 0.1 200)", "color(display-p3 1 0 0)", "lab(50% 40 59)", "lch(50% 40 59)", "hwb(0 0% 0%)"])
    assert.equal(css(`.a{color:${v}}`).length, 1, v);
});
test("any CSS named colour fails, not just white/black", () => {
  for (const v of ["red", "rebeccapurple", "Gainsboro"]) assert.equal(css(`.a{color:${v}}`).length, 1, v);
});
test("keywords transparent/currentColor/inherit pass", () =>
  assert.deepEqual(css(".a{color:currentColor;background:transparent;border-color:inherit}"), []));
test("colour words inside custom-property names do not count", () =>
  assert.deepEqual(css(".a{color:var(--on-white);background:var(--red-ish)}"), []));
test("an id selector string in JS that is not a colour passes", () =>
  assert.deepEqual(js('document.querySelector("#addtab"); q("#treelist")'), []));
test("CSS injected from a JS template string is checked", () =>
  assert.equal(js("const s = `.x{background:rgba(0,0,0,.5)}`;").length, 1));

// Behaviour beyond the brief's cases: each is a way the check could silently stop working.
test("a raw fallback inside var() is still caught", () => assert.equal(css(".a{color:var(--fg, #fff)}").length, 1));
test("a quoted string that is a colour word is not a colour", () =>
  assert.deepEqual(css('.a::after{content:"red";font-family:"Arial Black",monospace}'), []));
test("px font size and z-index in injected JS CSS are caught", () => {
  assert.equal(js("const s = `.x{font:600 11px/1 monospace}`;").length, 1);
  assert.equal(js("const s = `.x{z-index:9}`;").length, 1);
});
test("hex colour in an injected CSS declaration is caught", () =>
  assert.equal(js("const s = `.x{color:#fff}`;").length, 1));
test("style writes: display and cssText fail, flex passes", () => {
  assert.equal(js("el.style.display = 'none';").length, 1);
  assert.equal(js("el.style.cssText = 'a:b';").length, 1);
  assert.deepEqual(js("el.style.flex = r + ' 1 0'; if (el.style.left === x) {}"), []);
});
test("commented-out raw values are ignored, line numbers survive", () => {
  assert.deepEqual(css("/* #fff */ .a{color:var(--fg)}"), []);
  assert.match(css("/* one\n two */\n.a{\n color:#fff}")[0], /x\.css:4: raw hex colour/);
});
test("<style> blocks in HTML are checked", () =>
  assert.equal(css("<style>.a{color:#fff}</style>", "public/index.html").length, 1));
test("messages name the fix", () => {
  assert.match(css(".a{color:#fff}")[0], /use a token from public\/styles\/tokens\.css/);
  assert.match(js("el.style.color = x;")[0], /toggle a class or the hidden attribute/);
});
