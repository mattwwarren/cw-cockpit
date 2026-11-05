#!/usr/bin/env bash
# Fails if any source file carries a lint/type suppression comment. A suppressed
# checker is a disabled instrument: fix the code, or get explicit approval and
# change this list on purpose. Scans tracked AND untracked-but-not-ignored files.
set -euo pipefail
cd "$(dirname "$0")/.."

pattern='@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore|eslint-disable|# *noqa|# *type: *ignore|# *pyright: *ignore|# *mypy: *ignore-errors'

# Code only (docs may name these markers); the checker scripts themselves are excluded.
hits=$(git ls-files --cached --others --exclude-standard -- '*.mjs' '*.js' '*.ts' '*.py' '*.html' '*.css' \
  | grep -v '^scripts/' \
  | xargs -r grep -nE "$pattern" || true)

if [ -n "$hits" ]; then
  echo "Suppression comments are not allowed:" >&2
  echo "$hits" >&2
  exit 1
fi
echo "no suppression comments"
