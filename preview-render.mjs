// Turns a previewed file into a complete, inert HTML document. Everything that leaves this module
// is sanitized AND wrapped in a document whose first element is a restrictive CSP meta, so a
// sanitizer miss still cannot run script or reach the network. Renderers are a registry: markdown
// and HTML are the built-ins; config-defined command renderers are a later design.

import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

export const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:";

/** @type {import("sanitize-html").IOptions} */
const SANITIZE = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "img", "del", "ins", "details", "summary", "style", "input"],
  allowedAttributes: {
    "*": ["class", "id", "style", "title", "lang", "dir"],
    a: ["href", "name"],
    img: ["src", "alt", "width", "height"],
    input: ["type", "checked", "disabled"],
    ol: ["start"],
    td: ["align", "colspan", "rowspan"],
    th: ["align", "colspan", "rowspan"],
  },
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: { img: ["data"] },
  allowProtocolRelative: false,
  // <style> content is not sanitized: the CSP (no network, no fonts, no images but data:) is what
  // keeps it inert. buildDocument guarantees the CSP is the first element of the head.
  allowVulnerableTags: true,
  nonTextTags: ["script", "textarea", "option", "noscript", "title"],
  disallowedTagsMode: "discard",
  // Task-list checkboxes are the only input a markdown file needs; any other input is dropped.
  exclusiveFilter: (frame) => frame.tag === "input" && frame.attribs.type !== "checkbox",
};

/** @param {string} html */
export function sanitize(html) {
  return sanitizeHtml(html, SANITIZE);
}

/** @param {string} body  already sanitized */
export function buildDocument(body) {
  return [
    "<!doctype html><html><head>",
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="color-scheme" content="light dark">',
    // The page sets data-theme on <html> when the operator chose light or dark (features/preview.js).
    "<style>:root[data-theme=light]{color-scheme:light}:root[data-theme=dark]{color-scheme:dark}",
    "body{font:1rem/1.5 system-ui,sans-serif;margin:1rem;max-width:90ch;overflow-wrap:anywhere}",
    "pre{overflow:auto}img{max-width:100%}table{border-collapse:collapse}td,th{border:1px solid currentColor;padding:.25rem .5rem}</style>",
    `</head><body>${body}</body></html>`,
  ].join("");
}

/** @type {Map<string, (text: string) => string>} */
const renderers = new Map([
  ["markdown", (text) => sanitize(String(marked.parse(text, { gfm: true, async: false })))],
  ["html", (text) => sanitize(text)],
]);

/**
 * Register a renderer for a kind. Its output is sanitized like the built-ins.
 * @param {string} kind
 * @param {(text: string) => string} render  returns an HTML fragment
 */
export function registerRenderer(kind, render) {
  renderers.set(kind, (text) => sanitize(render(text)));
}

/**
 * @param {string} kind
 * @param {string} text
 * @returns {string} a complete HTML document
 */
export function renderPreview(kind, text) {
  const render = renderers.get(kind);
  if (!render) throw new Error(`no renderer for ${kind}`);
  return buildDocument(render(text));
}
