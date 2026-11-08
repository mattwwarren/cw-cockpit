// Front-end layering (lib <- core <- features <- app): a layer imports only itself and the layers below it.
//   public/lib/*       imports only public/lib/*
//   public/core/*      imports only public/lib/* and public/core/*
//   public/features/*  imports lib, core and other features
//   public/app.js      is the root: nothing imports it (index.html loads it)
// The check fails closed: an import it cannot resolve to a file under public/ (bare or absolute specifier, a path that
// climbs out of public/, a computed dynamic import) is a violation, never skipped.
import { lineAt, scanJs } from "./js-scan.mjs";

const APP = "public/app.js";
const LAYERS = [
  { dir: "public/lib/", allowed: ["public/lib/"], name: "public/lib is pure and may import only public/lib" },
  {
    dir: "public/core/",
    allowed: ["public/lib/", "public/core/"],
    name: "public/core may import only public/lib and public/core",
  },
];

/** Relative-path join without touching the filesystem. Returns null when it climbs above the root. */
export function resolveImport(fromPath, specifier) {
  const parts = fromPath.split("/").slice(0, -1);
  for (const seg of specifier.split("/")) {
    if (seg === "." || seg === "") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(seg);
  }
  return parts.join("/");
}

/**
 * Import specifiers (null specifier = computed) with their offsets, comments and string contents handled by the scanner.
 * @returns {{specifier: string | null, offset: number}[]}
 */
export function importsOf(text) {
  const { skeleton, strings } = scanJs(text);
  const literalAt = (quoteOffset) => strings.find((s) => s.quoteStart === quoteOffset && s.quote !== "`")?.text ?? null;
  const found = [];
  // import x from "…", export … from "…", import "…": a quote right after `from` or a bare `import`.
  for (const m of skeleton.matchAll(/\b(?:from|import)\s*(["'])/g)) {
    found.push({ specifier: literalAt(m.index + m[0].length - 1), offset: m.index });
  }
  // import("…") is checked when the argument is a plain string; anything else is computed.
  for (const m of skeleton.matchAll(/\bimport\s*\(\s*(.)?/g)) {
    const quote = m[1] === '"' || m[1] === "'" ? m.index + m[0].length - 1 : -1;
    found.push({ specifier: quote < 0 ? null : literalAt(quote), offset: m.index });
  }
  return found;
}

/**
 * @param {{path: string, text: string}[]} files
 * @returns {string[]}
 */
export function layeringViolations(files) {
  const out = [];
  for (const { path, text } of files) {
    if (!path.startsWith("public/") || !path.endsWith(".js")) continue;
    for (const { specifier, offset } of importsOf(text)) {
      const at = `${path}:${lineAt(text, offset)}`;
      if (specifier === null) {
        out.push(
          `${at}: dynamic import with a computed specifier cannot be layer-checked — import a string literal path.`,
        );
        continue;
      }
      if (!specifier.startsWith(".")) {
        out.push(
          `${at}: imports "${specifier}", which is not a relative path — front-end modules import by relative path (./x.js, ../core/x.js) so the layer rules can see them.`,
        );
        continue;
      }
      const target = resolveImport(path, specifier);
      if (target === null || !target.startsWith("public/")) {
        out.push(
          `${at}: imports "${specifier}", which climbs out of public/ — front-end modules may import only files under public/.`,
        );
        continue;
      }
      const base = `${at}: imports ${target}`;
      if (target === APP) {
        out.push(
          `${base} — nothing may import public/app.js (index.html loads it). Move shared code into features/ or core/.`,
        );
        continue;
      }
      const layer = LAYERS.find((l) => path.startsWith(l.dir));
      if (layer && !layer.allowed.some((dir) => target.startsWith(dir))) {
        out.push(
          `${base} — ${layer.name}. Move the shared code down into a lower layer, pass it in as an argument, or have the upper layer register a callback.`,
        );
      }
    }
  }
  return out;
}
