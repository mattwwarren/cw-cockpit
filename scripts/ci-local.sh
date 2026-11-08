#!/usr/bin/env bash
# The merge gate. Runs every check in order, fails fast, names the step that failed.
# CI (.github/workflows/ci.yml) runs this same script, so local and CI cannot drift.
#
#   scripts/ci-local.sh
#
# Needs: node, pnpm, uv, tmux, plus Xvfb and a window manager (icewm or openbox): the e2e
# suite runs Electron on a private X display and fails loudly without them.
# tmux is REQUIRED: the launcher integration test skips itself when tmux is missing, and
# a gate that silently skips a test is not a gate, so the preflight below refuses to run
# without it.
set -euo pipefail
cd "$(dirname "$0")/.."

for tool in node pnpm uv tmux; do
  command -v "$tool" >/dev/null 2>&1 || {
    printf 'missing required tool: %s\n' "$tool" >&2
    exit 1
  }
done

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
run "ratchets (axe allowlist may only shrink)" node scripts/check-ratchets.mjs
run "design tokens (raw values only in tokens.css)" node scripts/check-design-tokens.mjs
run "layering (lib <- core <- features <- app)" node scripts/check-layering.mjs
run "uv lockfile is current" uv lock --check
run "biome: lint + format + imports (warnings are errors)" pnpm exec biome check --error-on-warnings .
run "tsc: all JS, baseline" pnpm exec tsc -p tsconfig.json
run "tsc: server modules, strict" pnpm exec tsc -p tsconfig.strict.json
run "ruff: lint" uv run ruff check .
run "ruff: format" uv run ruff format --check .
run "mypy --strict" uv run mypy
run "tests" pnpm test
run "e2e: electron flows + axe (hermetic)" pnpm test:e2e

printf '\nGATE PASSED\n'
