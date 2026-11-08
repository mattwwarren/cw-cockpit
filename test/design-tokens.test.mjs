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

// ---- CSS nesting: declarations are found at every depth, not only in innermost blocks ----
test("a declaration beside a nested rule is caught", () => {
  assert.equal(css(".a{color:#fff; .b{margin:0}}").length, 1);
  assert.equal(css(".a{ .b{margin:0} color:#fff;}").length, 1);
});
test("a declaration beside a nested @media / @supports is caught", () => {
  assert.equal(css(".a{color:#fff; @media (min-width:1px){margin:0}}").length, 1);
  assert.equal(css(".a{color:#fff; @supports (display:grid){margin:0}}").length, 1);
});
test("a raw value inside a nested @media / @supports / nested rule is caught", () => {
  assert.equal(css(".a{@media (x){color:#fff}}").length, 1);
  assert.equal(css("@supports (display:grid){.a{z-index:5}}").length, 1);
  assert.equal(css(".a{ .b{font-size:13px} }").length, 1);
});
test("nested selector and at-rule preludes are not declarations", () => {
  assert.deepEqual(css(".a{margin:0; &:hover{color:var(--fg)} #cafe &{margin:0}}"), []);
  assert.deepEqual(css("@media (min-width:600px) and (color){.a{margin:0}}"), []);
});
test("braces inside strings and url() do not confuse the nesting", () => {
  assert.equal(css('.a::after{content:"}";color:#fff}').length, 1);
  assert.deepEqual(css('.a{background:url("data:image/svg+xml;utf8,<svg>{}</svg>")}'), []);
});

// ---- CSS inside JS strings gets the full declaration rules ----
test("injected CSS: hex in a longer value, shadows and named colours are caught", () => {
  assert.equal(js("const s = `.x{border:1px solid #fff}`;").length, 1);
  assert.equal(js("const s = `.x{box-shadow:0 0 #000}`;").length, 1);
  assert.equal(js("const s = `.x{color:red}`;").length, 1);
  assert.equal(js("const s = '.x{color:rgb(1,2,3)}';").length, 1);
});
test("injected CSS: nested rules and expressions are handled", () => {
  assert.equal(js("const s = `.x{color:#fff; .y{margin:0}}`;").length, 1);
  assert.equal(js(`const s = \`.x{width:\${w}px;color:red}\`;`).length, 1);
  assert.deepEqual(js(`const s = \`.x{width:\${w}px;color:var(--fg)}\`;`), []);
});
test("a hex colour inside a longer JS string is caught; selectors are not", () => {
  assert.equal(js("const b = '1px solid #fff';").length, 1);
  assert.equal(js("const b = 'color: #fff';").length, 1);
  assert.equal(js("const b = 'a,#abc';").length, 1);
  assert.deepEqual(js('document.querySelector("#addtab"); q("div #treelist, #toolbar-x")'), []);
});
test("a non-CSS brace string is not parsed as CSS", () => {
  assert.deepEqual(js("const m = `error: {code} red alert`;"), []);
});

// ---- inline-style bypasses ----
test("style bracket access and Object.assign onto style fail", () => {
  assert.equal(js("el.style['color'] = x;").length, 1);
  assert.equal(js("el.style[prop] = x;").length, 1);
  assert.equal(js("Object.assign(el.style, { color: x });").length, 1);
  assert.equal(js("Object.assign(this.pane.el.style, { left: x });").length, 1);
});
test("setAttribute('style') and style= inside strings fail", () => {
  assert.equal(js('el.setAttribute("style", "color:red");').length, 1);
  assert.equal(js("el.setAttribute('style', s);").length, 1);
  assert.equal(js("el.innerHTML = '<div style=\"left:1px\">';").length, 1);
  assert.equal(js(`el.innerHTML = \`<b style='x'>\${t}</b>\`;`).length, 1);
});
test("style.cssText and compound assignments fail", () => {
  assert.equal(js("el.style.cssText += 'a:b';").length, 1);
  assert.equal(js("el.style.color ||= x;").length, 1);
  assert.equal(js("el.style.color += x;").length, 1);
  assert.equal(js("el.style.opacity ??= x;").length, 1);
});
test("setProperty whose first argument is not a --custom literal fails", () => {
  assert.equal(js("el.style.setProperty(name, v);").length, 1);
  assert.equal(js("el.style.setProperty(`color`, v);").length, 1);
  assert.deepEqual(js("el.style.setProperty('--a', v); el.style.setProperty(`--b`, v);"), []);
});
test("aliasing the style object fails; geometry writes still pass", () => {
  assert.equal(js("const s = el.style; s.color = x;").length, 1);
  assert.equal(js("let s;\ns = this.el.style;").length, 1);
  assert.equal(js("paint(el.style);").length, 1);
  assert.deepEqual(js("el.style.width = w + 'px'; el.style.maxHeight = h; el.style.flex = r;"), []);
  assert.deepEqual(js("if (el.style.left === x) {}"), []);
});
test("style code in comments or strings is not a violation", () => {
  assert.deepEqual(js("// el.style.color = x;\n/* el.style['a'] = 1 */"), []);
  assert.deepEqual(js("const doc = 'set el.style.color = x';"), []);
});
test("comment-opener strings do not blind the scanner", () => {
  assert.equal(js('const g = "a/*"; el.style.color = x; const h = "*/";').length, 1);
  assert.equal(js("const u = 'a//b'; el.style.color = x;").length, 1);
  assert.equal(js("const re = /[/*]/; el.style.color = x;").length, 1);
  assert.equal(js(`const t = \`\${'/*'} x\`; el.style.color = x;`).length, 1);
});

// ---- raw font sizes in JS ----
test("a numeric fontSize option or assignment fails; a token read passes", () => {
  assert.equal(js("new Terminal({ fontSize: 15 });").length, 1);
  assert.equal(js("opts.fontSize = 14;").length, 1);
  assert.deepEqual(js("new Terminal({ fontSize: Number.parseFloat(cs.getPropertyValue('--font-term')) });"), []);
});
