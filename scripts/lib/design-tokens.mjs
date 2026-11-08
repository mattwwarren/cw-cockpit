// Raw design values (colours, font-size px, z-index numbers) live only in public/styles/tokens.css.
// Everything else references them through var(--token).

const TOKENS_FILE = "public/styles/tokens.css";

/** The 148 CSS Color 4 named colours (transparent and currentColor are keywords, not listed). */
const NAMED_COLORS =
  `aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown
burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod
darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen
darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue
firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew
hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan
lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray
lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid
mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream
mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen
paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue
saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen
steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen`.split(/\s+/);

const NAMED_COLOR_RE = new RegExp(`\\b(${NAMED_COLORS.join("|")})\\b`, "i");
const HEX_RE = /#[0-9a-fA-F]{3,8}\b/;
const COLOR_FN = "rgba?|hsla?|hwb|lab|lch|oklab|oklch";
const CSS_COLOR_FN_RE = new RegExp(`\\b(${COLOR_FN}|color)\\(`, "i");
const JS_COLOR_FN_RE = new RegExp(`\\b(${COLOR_FN})\\(`, "i");
const PX_RE = /\b\d+(\.\d+)?px\b/;
const Z_NUMBER_RE = /^\s*-?\d+\s*(!important)?\s*$/;

/** Inline-style properties JS may write: geometry that is computed at run time. Colour, display etc. belong in CSS. */
const JS_STYLE_ALLOWED = new Set([
  "left",
  "top",
  "right",
  "bottom",
  "width",
  "height",
  "maxWidth",
  "maxHeight",
  "minWidth",
  "minHeight",
  "transform",
  "flex",
  "flexBasis",
  "gridTemplateColumns",
  "gridTemplateRows",
]);

const USE_TOKEN = "use a token from public/styles/tokens.css (add one there if no role fits)";
const USE_CLASS =
  "toggle a class or the hidden attribute and style it in public/styles/*.css; JS may only set geometry or a --custom property";

const blank = (s) => s.replace(/[^\n]/g, " ");
const lineAt = (text, offset) => text.slice(0, offset).split("\n").length;

/** Replace comments with spaces so offsets (and therefore line numbers) stay valid. */
function stripBlockComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, blank);
}
function stripJsComments(text) {
  return stripBlockComments(text).replace(/(^|[^:"'`\\])\/\/.*$/gm, (m, lead) => lead + blank(m.slice(lead.length)));
}

/** Keep only the contents of `<style>` elements, blanking everything else. */
function styleElements(html) {
  const keep = [];
  let last = 0;
  for (const m of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    const start = m.index + m[0].indexOf(m[1]);
    keep.push(blank(html.slice(last, start)), m[1]);
    last = start + m[1].length;
  }
  keep.push(blank(html.slice(last)));
  return keep.join("");
}

/**
 * CSS declarations in the innermost `{…}` blocks of `text`.
 * @returns {{prop: string, value: string, offset: number}[]}
 */
function declarations(text) {
  const out = [];
  for (const block of text.matchAll(/\{([^{}]*)\}/g)) {
    let offset = block.index + 1;
    for (const decl of block[1].split(";")) {
      const colon = decl.indexOf(":");
      if (colon > 0) {
        const lead = decl.length - decl.trimStart().length;
        out.push({
          prop: decl.slice(0, colon).trim().toLowerCase(),
          value: decl.slice(colon + 1),
          offset: offset + lead,
        });
      }
      offset += decl.length + 1;
    }
  }
  return out;
}

/** Declaration-level rules. `names` enables named colours, `hex` hex literals, `colorFn` (a RegExp or null) colour functions. */
function declarationProblems(text, { names, hex, colorFn }) {
  const out = [];
  for (const { prop, value, offset } of declarations(text)) {
    // var(--name) → var(): a custom-property name such as --on-white is never a colour, but a raw fallback still is.
    const bare = value.replace(/var\(\s*--[\w-]+/g, "var(");
    if (hex && HEX_RE.test(bare)) out.push([offset, "raw hex colour"]);
    if (colorFn?.test(bare)) out.push([offset, "raw colour function"]);
    if (names) {
      const words = bare.replace(/(["'])(?:\\.|(?!\1).)*\1|url\([^)]*\)/g, " ");
      const named = NAMED_COLOR_RE.exec(words);
      if (named) out.push([offset, `raw named colour "${named[1]}"`]);
    }
    if ((prop === "font-size" || prop === "font") && PX_RE.test(bare)) out.push([offset, "raw font size in px"]);
    if (prop === "z-index" && Z_NUMBER_RE.test(bare)) out.push([offset, "raw z-index number"]);
  }
  return out;
}

/** JS-only rules; CSS that JS injects from template strings gets the declaration rules too. */
function scriptProblems(text) {
  const out = [];
  for (const m of text.matchAll(/["'`]#[0-9a-fA-F]{3,8}["'`]/g)) out.push([m.index, "raw hex colour"]);
  for (const m of text.matchAll(/:\s*#[0-9a-fA-F]{3,8}\b/g)) out.push([m.index, "raw hex colour"]);
  for (const m of text.matchAll(new RegExp(JS_COLOR_FN_RE, "gi"))) out.push([m.index, "raw colour function"]);
  for (const m of text.matchAll(/\.style\.([a-zA-Z]+)\s*=(?!=)/g)) {
    if (!JS_STYLE_ALLOWED.has(m[1])) out.push([m.index, `inline style write to style.${m[1]}`, USE_CLASS]);
  }
  for (const m of text.matchAll(/\.style\.setProperty\(\s*["'`](?!--)/g))
    out.push([m.index, "style.setProperty on a non-custom property", USE_CLASS]);
  return out;
}

/**
 * @param {{path: string, text: string}[]} files
 * @returns {string[]}
 */
export function tokenViolations(files) {
  const out = [];
  for (const { path, text } of files) {
    if (path === TOKENS_FILE) continue;
    let found = [];
    if (path.endsWith(".css")) {
      found = declarationProblems(stripBlockComments(text), { names: true, hex: true, colorFn: CSS_COLOR_FN_RE });
    } else if (path.endsWith(".js")) {
      const code = stripJsComments(text);
      found = [...scriptProblems(code), ...declarationProblems(code, { names: false, hex: false, colorFn: null })];
    } else if (path.endsWith(".html")) {
      const css = styleElements(stripBlockComments(text));
      found = declarationProblems(css, { names: true, hex: true, colorFn: CSS_COLOR_FN_RE });
      for (const m of text.matchAll(/\sstyle\s*=\s*["']/gi)) found.push([m.index, "inline style attribute", USE_CLASS]);
    }
    const seen = new Set();
    for (const [offset, what, fix = USE_TOKEN] of found.sort((a, b) => a[0] - b[0])) {
      const message = `${path}:${lineAt(text, offset)}: ${what} — ${fix}.`;
      if (!seen.has(message)) {
        seen.add(message);
        out.push(message);
      }
    }
  }
  return out;
}

/** Files the design-token check applies to. */
export function inTokenScope(path) {
  return path.startsWith("public/") && /\.(css|js|html)$/.test(path) && path !== TOKENS_FILE;
}
