#!/usr/bin/env bash
# The merge gate. Runs every check in order, fails fast, names the step that failed.
# CI (.github/workflows/ci.yml) runs this same script, so local and CI cannot drift.
#
#   scripts/ci-local.sh
#
# Needs: node + pnpm, uv, tmux (the launcher integration test skips without tmux,
# but CI installs it so it always runs there).
set -euo pipefail
cd "$(dirname "$0")/.."

run() {
  local name="$1"
  shift
  printf '\n==> %s\n' "$name"
  if ! "$@"; then
    printf '\nGATE FAILED at: %s\n' "$name" >&2
    exit 1
  fi
}

run "no suppression comments" scripts/check-no-suppressions.sh
run "uv lockfile is current" uv lock --check
run "biome: lint + format + imports (warnings are errors)" pnpm exec biome check --error-on-warnings .
run "tsc: all JS, baseline" pnpm exec tsc -p tsconfig.json
run "tsc: server modules, strict" pnpm exec tsc -p tsconfig.strict.json
run "ruff: lint" uv run ruff check .
run "ruff: format" uv run ruff format --check .
run "mypy --strict" uv run mypy
run "tests" pnpm test

printf '\nGATE PASSED\n'
