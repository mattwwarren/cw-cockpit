#!/usr/bin/env bash
# Fails if any source file carries a lint/type suppression comment. A suppressed
# checker is a disabled instrument: fix the code, or get explicit approval and
# change this list on purpose. Scans tracked AND untracked-but-not-ignored files.
#
# Fails closed: a scan that cannot run (grep error, unreadable file) is a failure,
# never a pass. File names are NUL-delimited, so spaces and odd characters are safe.
set -euo pipefail
cd "$(dirname "$0")/.."

pattern='@ts-ignore|@ts-expect-error|@ts-nocheck|biome-ignore|eslint-disable|prettier-ignore'
pattern+='|# *noqa|# *ruff: *noqa|# *fmt: *(off|skip)|# *isort: *skip'
pattern+='|# *type: *ignore|# *pyright: *ignore|# *mypy: *ignore-errors|# *pylint: *disable'

# Code only (docs may name these markers); the checker scripts themselves are excluded.
# The listing goes through a temp file, not a process substitution: `set -e` cannot
# see a failure inside `< <(...)`, and a failed listing must never read as "clean".
list_file=$(mktemp)
trap 'rm -f "$list_file"' EXIT
if ! git ls-files -z --cached --others --exclude-standard -- \
  '*.mjs' '*.js' '*.ts' '*.py' '*.html' '*.css' ':(exclude)scripts' >"$list_file"; then
  echo "cannot list files with git (not a work tree, bad GIT_DIR, dubious ownership?); refusing to call the tree clean" >&2
  exit 2
fi

files=()
while IFS= read -r -d '' f; do
  files+=("$f")
done <"$list_file"

# A repo this gate guards always has source files; finding none means the scan
# did not see the tree, which is a failure, not a pass.
if [ "${#files[@]}" -eq 0 ]; then
  echo "no source files found to scan; refusing to call the tree clean" >&2
  exit 2
fi

# grep exits 0 on a match, 1 on no match, >=2 on error. Only 1 is "clean".
set +e
hits=$(grep -nHE -- "$pattern" "${files[@]}")
rc=$?
set -e

if [ "$rc" -eq 0 ]; then
  echo "Suppression comments are not allowed:" >&2
  echo "$hits" >&2
  exit 1
elif [ "$rc" -ge 2 ]; then
  echo "suppression scan failed (grep exit $rc); refusing to call the tree clean" >&2
  exit "$rc"
fi
echo "no suppression comments"
