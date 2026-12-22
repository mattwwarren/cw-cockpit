// The external test tier: test/external/<name>.external.mjs holds tests of behaviour we rely on but do not own.
// The merge gate must run none of them, and they must not lean on the gate-only kit (the gate's tests, the axe
// gate, the gate scripts). This check fails closed: a gate command it cannot read is a problem, never a pass.
import { posix } from "node:path";
import { lineAt } from "./js-scan.mjs";
import { importsOf, resolveImport } from "./layering.mjs";

const TIER = "test/external/";
const TIER_GLOB = `${TIER}*.external.mjs`;
const TIER_SCRIPT = "test:external";
const GATE_ONLY_FILES = ["test/e2e/a11y-kit.mjs", "test/e2e/axe.mjs"];
const GATE_TEST = /\.(test|e2e)\.mjs$/;

const isExternalTest = (path) =>
  path.startsWith(TIER) && path.endsWith(".external.mjs") && !path.slice(TIER.length).includes("/");
const isGateOnly = (path) => GATE_TEST.test(path) || GATE_ONLY_FILES.includes(path) || path.startsWith("scripts/");

// One piece of shell text: continuation, escape, '…', "…", comment, separator, blank, lone quote, any character.
const PIECE =
  /\\\n|\\([\s\S])|'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|(?<![^\s;&|()])#[^\n]*|(&&|(?<![<>])&(?!>)|[;|()\n])|([ \t\r]+)|(["'])|([\s\S])/g;

// One step through shell text, as far as finding substitutions needs. Inside "…", quotes and # are plain text.
const IN_CODE = /\\[\s\S]|\$\(|(?<![^\s;&|()])#[^\n]*|'[^']*'|[\s\S]/y;
const IN_QUOTES = /\\[\s\S]|\$\(|[\s\S]/y;
const RUNNER_NAME = /\b(pnpm|npm|node)\b/;
// The package.json scripts an install runs by itself.
const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall", "preprepare", "prepare", "postprepare"];

/**
 * The source of each substitution the shell runs, `$(…)` or backticks, on the whole lines it spans: coarse, so
 * that a paren the scan misjudges does not hide the rest of a line. An unclosed one runs to the end.
 */
function substitutionLines(script) {
  const found = [];
  const open = [];
  const take = (start, end) => {
    const newline = script.indexOf("\n", end);
    found.push(script.slice(script.lastIndexOf("\n", start) + 1, newline < 0 ? script.length : newline));
  };
  for (let at = 0; at < script.length; ) {
    const inside = open.at(-1)?.close;
    const step = inside === '"' ? IN_QUOTES : IN_CODE;
    step.lastIndex = at;
    const [token] = step.exec(script);
    if (token === inside) {
      const { start } = open.pop();
      if (start !== undefined) take(start, at);
    } else if (token === "$(") open.push({ close: ")", start: at });
    else if (token === "`") open.push({ close: "`", start: at });
    else if (token === '"') open.push({ close: '"' });
    else if (token === "(" && inside !== '"') open.push({ close: ")" });
    at += token.length;
  }
  for (const { start } of open) if (start !== undefined) take(start, script.length);
  return found;
}

/** The script's commands as word lists, split where the shell splits them; quotes and comments respected. */
function commandsOf(script) {
  const commands = [[]];
  let word = null;
  let unterminated = false;
  const endWord = () => {
    if (word !== null) commands.at(-1).push(word);
    word = null;
  };
  for (const [, escaped, single, double, separator, blank, quote, char] of script.matchAll(PIECE)) {
    const literal = escaped ?? single ?? double ?? char;
    if (literal !== undefined) word = (word ?? "") + literal;
    else if (blank !== undefined) endWord();
    else if (separator !== undefined) {
      endWord();
      commands.push([]);
    } else if (quote !== undefined) unterminated = true;
  }
  endWord();
  return { commands, unterminated };
}

const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{"]);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

/** A command without the gate's `run "label"`, leading shell keywords and VAR=x assignments. */
function bareCommand(words) {
  let start = words[0] === "run" ? 2 : 0;
  while (start < words.length && (KEYWORDS.has(words[start]) || ASSIGNMENT.test(words[start]))) start++;
  return words.slice(start);
}

/** Commands whose words only name things: they run none of them. */
const onlyNames = ([first, second]) =>
  ["printf", "echo", "for"].includes(first) || (first === "command" && second === "-v");

// A redirection word: its target is attached (>log, 2>&1) or, when the second group is empty, the next word.
const REDIRECTION = /^(?:\d*|&)(?:>>?|<)(&?)(.*)$/;

/** The words a command is given, without its redirections. */
function argumentsOf(words) {
  const out = [];
  for (let at = 0; at < words.length; at++) {
    const redirection = REDIRECTION.exec(words[at]);
    if (redirection === null) out.push(words[at]);
    else if (redirection[1] === "" && redirection[2] === "") at++;
  }
  return out;
}

/**
 * What a shell script runs, following package.json scripts.
 * @returns {{tests: string[][], reached: Set<string>, unverifiable: Set<string>}}
 *   tests: the targets of each `node --test`. reached: commands naming the tier. unverifiable: commands not understood.
 */
function follow(shellText, scripts) {
  const run = { tests: [], reached: new Set(), unverifiable: new Set() };
  const followed = new Set();
  let installed = false;

  function script(text) {
    const { commands, unterminated } = commandsOf(text);
    if (unterminated) run.unverifiable.add("an unterminated quote");
    // Checked before assignments and naming commands are dropped: both still run a substitution.
    for (const lines of substitutionLines(text)) {
      if (RUNNER_NAME.test(lines)) run.unverifiable.add(`a substitution naming a runner: ${lines}`);
    }
    for (const words of commands.map(bareCommand)) if (!onlyNames(words)) command(words);
  }

  function command(words) {
    if (words.some((w) => w === TIER_SCRIPT || /test\/external(\/|$)/.test(w))) run.reached.add(words.join(" "));
    const at = words.findIndex((w) => ["pnpm", "npm", "node"].includes(posix.basename(w)));
    if (at < 0) return;
    const [program, ...args] = words.slice(at);
    if (posix.basename(program) === "node") node(args, words);
    else packageManager(args, words);
  }

  function node(args, words) {
    if (args.some((a) => a.startsWith("--run"))) run.unverifiable.add(words.join(" "));
    if (args.includes("--test")) run.tests.push(args.filter((a) => !a.startsWith("-")));
  }

  function scriptsNamed(names) {
    for (const name of names) if (Object.hasOwn(scripts, name)) script(scripts[name]);
  }

  function install() {
    if (installed) return;
    installed = true;
    scriptsNamed(INSTALL_SCRIPTS);
  }

  function packageManager(args, words) {
    const [first, second] = args;
    if (first === "install") {
      install();
      return;
    }
    if (first === "exec" && second !== undefined && !second.startsWith("-")) {
      command(args.slice(1));
      return;
    }
    const name = first === "run" ? second : first;
    // pnpm and npm append what follows the name to the script's command, which is not read here.
    const forwarded = argumentsOf(args.slice(first === "run" ? 2 : 1));
    if (!Object.hasOwn(scripts, name ?? "") || forwarded.length > 0) {
      run.unverifiable.add(words.join(" "));
      return;
    }
    if (followed.has(name)) return;
    followed.add(name);
    scriptsNamed([`pre${name}`, name, `post${name}`]);
  }

  script(shellText);
  return run;
}

// The only `node --test` targets the check can expand: a literal .mjs path, or <literal dirs>/*<suffix>.mjs.
const TARGET = /^(?:[\w.-]+\/)*\*?[\w.-]*\.mjs$/;

function matches(path, target) {
  const [prefix, suffix] = target.split("*");
  if (suffix === undefined) return path === target;
  return path.startsWith(prefix) && path.endsWith(suffix) && !path.slice(prefix.length).includes("/");
}

function gateProblems(paths, scripts, gateScript) {
  const run = follow(gateScript, scripts);
  const external = paths.filter((p) => p.startsWith(TIER));
  if (run.tests.length === 0) run.unverifiable.add("no node --test found in the gate");
  const reached = new Set(run.reached);
  for (const targets of run.tests) {
    if (targets.length === 0) run.unverifiable.add("node --test with no target (its defaults include the tier)");
    for (const target of targets) {
      const path = TARGET.test(target) ? resolveImport("", target) : null;
      if (path === null) run.unverifiable.add(`node --test ${target}`);
      else if (external.some((file) => matches(file, path))) reached.add(`node --test ${target}`);
    }
  }
  return [
    ...[...reached].map((c) => `scripts/ci-local.sh: the gate runs the external tier: ${c}`),
    ...[...run.unverifiable].map((c) => `scripts/ci-local.sh: cannot verify what the gate runs: ${c}`),
  ];
}

function tierScriptProblems(scripts) {
  const { tests } = follow(scripts[TIER_SCRIPT] ?? "", scripts);
  if (JSON.stringify(tests) === JSON.stringify([[TIER_GLOB]])) return [];
  return [`package.json: "${TIER_SCRIPT}" must run exactly node --test ${TIER_GLOB}`];
}

function layoutProblems(paths) {
  const out = [];
  for (const path of paths) {
    if (path.endsWith(".external.mjs") && !isExternalTest(path)) {
      out.push(`${path}: an external test belongs directly in ${TIER}`);
    }
    if (path.startsWith(TIER) && GATE_TEST.test(path)) {
      out.push(`${path}: would never run; name an external test <name>.external.mjs`);
    }
  }
  if (!paths.some(isExternalTest)) out.push(`${TIER}: no external test files (node --test would pass on nothing)`);
  for (const path of GATE_ONLY_FILES) {
    if (!paths.includes(path)) out.push(`${path}: stale gate-only entry; update GATE_ONLY_FILES`);
  }
  return out;
}

/** The file's imports, each with the repo path it points at (null when bare or computed). */
function importsFrom({ path, text }) {
  return importsOf(text).map(({ specifier, offset }) => ({
    computed: specifier === null,
    target: specifier?.startsWith(".") ? resolveImport(path, specifier) : null,
    at: `${path}:${lineAt(text, offset)}`,
  }));
}

function importProblems(files) {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const out = new Set();
  for (const file of files) {
    if (!file.path.startsWith(TIER)) {
      for (const { target, at } of importsFrom(file)) {
        if (target?.startsWith(TIER)) out.add(`${at}: imports ${target}, which would run external tests in the gate`);
      }
      continue;
    }
    const seen = new Set([file.path]);
    const chains = [[file.path]];
    for (const chain of chains) {
      for (const { computed, target, at } of importsFrom(byPath.get(chain.at(-1)))) {
        if (computed) out.add(`${at}: computed import() in the external tier cannot be checked`);
        if (target === null) continue;
        if (isGateOnly(target)) {
          out.add(`${at}: external tier reaches the gate-only kit: ${[...chain, target].join(" -> ")}`);
        } else if (byPath.has(target) && !seen.has(target)) {
          seen.add(target);
          chains.push([...chain, target]);
        }
      }
    }
  }
  return [...out];
}

/**
 * @param {{files: {path: string, text: string}[], scripts: Record<string, string>, gateScript: string}} tree
 * @returns {string[]}
 */
export function externalTierProblems({ files, scripts, gateScript }) {
  const paths = files.map((f) => f.path);
  return [
    ...layoutProblems(paths),
    ...gateProblems(paths, scripts, gateScript),
    ...tierScriptProblems(scripts),
    ...importProblems(files),
  ];
}
