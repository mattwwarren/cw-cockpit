// Front-end layering (lib <- core <- features <- app): a layer imports only itself and the layers below it.
//   public/lib/*       imports only public/lib/*
//   public/core/*      imports public/lib/* and public/core/*; never features/ or app.js
//   public/features/*  imports lib, core and other features
//   public/app.js      is the root: nothing imports it (index.html loads it)

const APP = "public/app.js";

/** Relative-path join without touching the filesystem. Returns null when it climbs above the root. */
function resolveImport(fromPath, specifier) {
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

/** Import specifiers with their line numbers, comments ignored. */
function importsOf(text) {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:])\/\/.*$/gm, "$1");
  const found = [];
  const patterns = [
    /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const re of patterns) {
    for (const m of code.matchAll(re)) found.push({ specifier: m[1], line: code.slice(0, m.index).split("\n").length });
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
    for (const { specifier, line } of importsOf(text)) {
      if (!specifier.startsWith(".")) continue;
      const target = resolveImport(path, specifier);
      if (target === null) continue;
      const at = `${path}:${line}: imports ${target}`;
      if (target === APP) {
        out.push(
          `${at} — nothing may import public/app.js (index.html loads it). Move shared code into features/ or core/.`,
        );
      } else if (path.startsWith("public/lib/") && !target.startsWith("public/lib/")) {
        out.push(
          `${at} — public/lib is pure and may import only public/lib. Pass what it needs in as arguments, or move this file up into core/.`,
        );
      } else if (path.startsWith("public/core/") && target.startsWith("public/features/")) {
        out.push(
          `${at} — public/core may not import public/features. Move the shared code down into core/ or lib/, or have the feature register a callback with core.`,
        );
      }
    }
  }
  return out;
}
