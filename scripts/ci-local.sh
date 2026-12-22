#!/usr/bin/env bash
# The merge gate. Runs every check in order, fails fast, names the step that failed.
# CI (.github/workflows/ci.yml) runs this same script, so local and CI cannot drift.
#
#   scripts/ci-local.sh
#
# Needs: node, pnpm, uv, tmux, python3, Xvfb, xprop and a window manager (icewm or openbox),
# plus libXtst (X11 test input): the e2e suite runs Electron on a private X display and probes
# it with xprop. On Debian/Ubuntu: apt install tmux xvfb x11-utils icewm libxtst6
# tmux is REQUIRED: the launcher integration test skips itself when tmux is missing, and
# a gate that silently skips a test is not a gate, so the preflight below refuses to run
# without it.
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in node pnpm uv tmux python3 Xvfb xprop; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'missing required tool: %s\n' "$tool" >&2
    case "$tool" in
      Xvfb | xprop) printf 'install it with: apt install xvfb x11-utils (e2e runs Electron on a private X display)\n' >&2 ;;
      tmux) printf 'install it with your package manager (the launcher test needs a real tmux)\n' >&2 ;;
    esac
    exit 1
  }
done
command -v icewm >/dev/null 2>&1 || command -v openbox >/dev/null 2>&1 || {
  printf 'missing required tool: a window manager (icewm or openbox)\n' >&2
  printf 'install it with: apt install icewm (e2e needs one on its private X display)\n' >&2
  exit 1
}

run() {
  local name="$1"
  shift
  printf '\n==> %s\n' "$name"
  if ! "$@"; then
    printf '\nGATE FAILED at: %s\n' "$name" >&2
    exit 1
  fi
}

# Install from the lockfiles first so a local run cannot pass against stale
# node_modules or .venv (CI relies on these steps too: one place, no drift).
run "install: node deps (frozen lockfile)" pnpm install --frozen-lockfile
run "install: python deps (frozen lockfile)" uv sync --frozen
# Electron 45 has no install script: pnpm leaves node_modules/electron without a binary and the
# first launch would download it inside the e2e harness's launch timeout. Fetch it here instead
# (verified on a fresh frozen install under pnpm 11; a no-op when already installed).
run "install: electron binary" node node_modules/electron/install.js

run "no suppression comments" scripts/check-no-suppressions.sh
run "size budget (<=400 lines, shrink-only ratchet)" node scripts/check-size-budget.mjs
run "ratchets (axe allowlist and e2e time budget may only shrink)" node scripts/check-ratchets.mjs
run "design tokens (raw values only in tokens.css)" node scripts/check-design-tokens.mjs
run "layering (lib <- core <- features <- app)" node scripts/check-layering.mjs
run "import cycles (feature cycles may only shrink)" node scripts/check-import-cycles.mjs
run "external tier (the gate runs none of it)" node scripts/check-external-tier.mjs
run "uv lockfile is current" uv lock --check
run "biome: lint + format + imports (warnings are errors)" pnpm exec biome check --error-on-warnings .
run "tsc: all JS, baseline" pnpm exec tsc -p tsconfig.json
run "tsc: server modules, strict" pnpm exec tsc -p tsconfig.strict.json
run "ruff: lint" uv run ruff check .
run "ruff: format" uv run ruff format --check .
run "mypy --strict" uv run mypy
run "tests" pnpm test
run "e2e: electron flows + axe (hermetic)" pnpm test:e2e
run "e2e time budget (may only shrink)" node scripts/check-e2e-budget.mjs

printf '\nGATE PASSED\n'
