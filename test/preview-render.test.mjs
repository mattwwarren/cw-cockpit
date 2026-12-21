import assert from "node:assert/strict";
import { test } from "node:test";
import { buildDocument, CSP, registerRenderer, renderPreview, sanitize } from "../preview-render.mjs";

test("scripts, handlers and javascript: URLs are removed", () => {
  assert.doesNotMatch(sanitize("<p>ok</p><script>alert(1)</script>"), /script|alert/);
  assert.doesNotMatch(sanitize('<img src="x" onerror="alert(1)">'), /onerror|alert/);
  assert.doesNotMatch(sanitize('<a href="javascript:alert(1)">x</a>'), /javascript:/i);
  assert.doesNotMatch(sanitize('<a href="  JaVaScRiPt:alert(1)">x</a>'), /javascript:/i);
  assert.doesNotMatch(sanitize('<a href="jav&#x61;script:alert(1)">x</a>'), /javascript|alert/i);
  assert.doesNotMatch(sanitize('<a href="vbscript:msgbox(1)">x</a>'), /vbscript/i);
  assert.doesNotMatch(sanitize('<p onclick="alert(1)" onmouseover="alert(2)">x</p>'), /onclick|onmouseover|alert/);
});

test("data: HTML links and protocol-relative images are removed", () => {
  assert.doesNotMatch(sanitize('<a href="data:text/html,<script>alert(1)</script>">x</a>'), /data:text|alert/);
  assert.doesNotMatch(sanitize('<img src="//evil.example/x.png">'), /evil\.example/);
  assert.doesNotMatch(
    sanitize('<img src="data:image/png;base64,AA" srcset="https://evil.example/x 2x">'),
    /srcset|evil/,
  );
});

test("active and embedding tags are removed", () => {
  for (const tag of [
    "iframe",
    "object",
    "embed",
    "form",
    "svg",
    "math",
    "base",
    "link",
    "meta",
    "button",
    "textarea",
    "noscript",
  ]) {
    assert.doesNotMatch(sanitize(`<${tag} src="x" href="x" action="x"></${tag}>`), new RegExp(`<${tag}`, "i"), tag);
  }
});

test("structure, styles and data images survive", () => {
  assert.match(sanitize("<h2>Title</h2><table><tr><td>a</td></tr></table>"), /<h2>Title<\/h2>.*<table>/s);
  assert.match(sanitize("<style>p{color:red}</style><p class='a'>x</p>"), /<style>p\{color:red\}<\/style>/);
  assert.match(sanitize("<p id='i' class='a' style='color:red'>x</p>"), /id="i".*class="a"|class="a".*id="i"/);
  assert.match(sanitize('<img src="data:image/png;base64,AAAA" alt="a">'), /src="data:image\/png;base64,AAAA"/);
  assert.doesNotMatch(sanitize('<img src="https://example.com/x.png">'), /example\.com/);
  assert.match(sanitize('<a href="https://example.com/">x</a>'), /href="https:\/\/example\.com\/"/);
});

test("only checkbox inputs survive; a text input is dropped", () => {
  assert.match(sanitize('<input type="checkbox" checked disabled>'), /<input[^>]*type="checkbox"/);
  assert.doesNotMatch(sanitize('<input type="text" value="x">'), /<input/);
});

test("a full HTML document keeps its body but not its head text", () => {
  const out = sanitize("<html><head><title>Secret Title</title></head><body><p>body text</p></body></html>");
  assert.match(out, /body text/);
  assert.doesNotMatch(out, /Secret Title/);
});

test("markdown renders GFM and still sanitizes raw HTML inside it", () => {
  const doc = renderPreview(
    "markdown",
    "# Hello\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n\n<script>alert(1)</script>\n",
  );
  assert.match(doc, /<h1[^>]*>Hello<\/h1>/);
  assert.match(doc, /<table>/);
  assert.match(doc, /<input(?=[^>]*type="checkbox")(?=[^>]*\bchecked\b)[^>]*>/);
  assert.doesNotMatch(doc.slice(doc.indexOf("</head>")), /<script|alert/);
});

test("the document begins with the CSP meta as its first element, and has no charset meta", () => {
  const doc = renderPreview("html", "<p>x</p>");
  assert.equal(CSP, "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  assert.ok(
    doc.startsWith(`<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${CSP}">`),
    doc.slice(0, 200),
  );
  assert.doesNotMatch(doc.slice(0, 200), /charset/i);
});

test("sanitized content can never add a second CSP", () => {
  const doc = renderPreview("html", '<meta http-equiv="Content-Security-Policy" content="default-src *"><p>x</p>');
  assert.equal(doc.split("Content-Security-Policy").length - 1, 1);
  assert.ok(doc.includes(`content="${CSP}"`));
  assert.doesNotMatch(doc, /default-src \*/);
});

test("buildDocument puts the CSP before the body", () => {
  const doc = buildDocument("<p>x</p>");
  assert.ok(doc.indexOf("Content-Security-Policy") < doc.indexOf("<body>"));
  assert.match(doc, /<body><p>x<\/p><\/body><\/html>$/);
});

test("an unknown renderer kind is an error, not a passthrough", () => {
  assert.throws(() => renderPreview("pdf", "x"), /no renderer/);
});

test("a custom registered renderer's output is sanitized too", () => {
  registerRenderer("custom-test", () => '<script>alert(1)</script><p onclick="x()">ok</p>');
  const doc = renderPreview("custom-test", "ignored");
  assert.match(doc, /<p>ok<\/p>/);
  assert.doesNotMatch(doc.slice(doc.indexOf("</head>")), /script|alert|onclick/);
});

test("buildDocument's colour scheme follows the page's data-theme, and the system's without one", () => {
  const doc = buildDocument("<p>x</p>");
  assert.match(doc, /<meta name="color-scheme" content="light dark">/);
  assert.match(doc, /:root\[data-theme=light\]\{color-scheme:light\}/);
  assert.match(doc, /:root\[data-theme=dark\]\{color-scheme:dark\}/);
});
