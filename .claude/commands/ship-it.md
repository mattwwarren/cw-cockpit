---

description: "Ship the current branch as a PR (cw-cockpit project ship-it)"
argument-hint: "[--base <branch>] [--title <value>] [--body-file <path>] [--draft]"
allowed-tools: ["Bash", "Read", "Write"]
---

# Ship It (cw-cockpit)

Project-level ship-it for cw-cockpit. Runs after `/prep-pr` has finished its
self-review and quality gates (`scripts/ci-local.sh`, see `CLAUDE.md`). It pushes,
creates the PR, applies the repo's auto-merge policy, registers the review
monitor, and runs the finalize verification. Do not re-run the quality gates here.

**Arguments:** "$ARGUMENTS"

## Step 1: Parse arguments

```bash
BASE=main
EXPLICIT_TITLE=""
BODY_FILE=""
DRAFT=""
set -- $ARGUMENTS
while [ $# -gt 0 ]; do
  case "$1" in
    --base) BASE="$2"; shift 2 ;;
    --title) EXPLICIT_TITLE="$2"; shift 2 ;;
    --body-file) BODY_FILE="$2"; shift 2 ;;
    --draft) DRAFT="--draft"; shift ;;
    *) shift ;;
  esac
done
```

Titles with spaces must be passed through the tool call as one argument, not split
here; if the title contains spaces, set `EXPLICIT_TITLE` directly instead.

## Step 2: Confirm the branch is pushed

```bash
BRANCH=$(git branch --show-current)
git push -u origin "$BRANCH" 2>&1
test "$(git rev-parse origin/"$BRANCH")" = "$(git rev-parse HEAD)"
```

If the push fails (diverged), BLOCK and report it. Never force-push from here.

## Step 3: Create the PR

Title, first match wins: `--title`; the first conventional commit
(`feat|fix|refactor|build|perf|ci`) on the branch; otherwise the first commit
subject. Body: `--body-file` if given, otherwise generated from the commits.

```bash
git fetch origin "$BASE" --quiet
if [ -n "$EXPLICIT_TITLE" ]; then
  TITLE="$EXPLICIT_TITLE"
else
  TITLE=$(git log --reverse --format='%s' "origin/$BASE..HEAD" \
    | grep -E '^(feat|fix|refactor|build|perf|ci)(\(.*\))?:' | head -1)
  [ -n "$TITLE" ] || TITLE=$(git log --reverse --format='%s' "origin/$BASE..HEAD" | head -1)
fi

if [ -z "$BODY_FILE" ]; then
  BODY_FILE=$(mktemp)
  {
    echo "## Summary"
    echo
    git log --reverse --format='- %s' "origin/$BASE..HEAD"
    echo
    # Carry issue-closing trailers from the commits into the PR body.
    git log --format='%B' "origin/$BASE..HEAD" | grep -oE '(Closes|Fixes) #[0-9]+' | sort -u
    echo
    echo "Quality gate: \`scripts/ci-local.sh\` was run by /prep-pr before shipping."
  } > "$BODY_FILE"
fi

gh pr create --base "$BASE" --head "$BRANCH" --title "$TITLE" --body-file "$BODY_FILE" $DRAFT
```

The body is composed text leaving this machine:
re-read it before sending for client names, ticket IDs from other projects, and
any path that embeds an employer or private repo. Redact or drop them.

If `gh pr create` fails, BLOCK with its error verbatim.

## Step 4: Apply the auto-merge policy

`.claude/project-config.yaml` sets `pr.auto_merge: true`: the `main` ruleset
requires the `gate` check, so an armed PR merges only once it is green. The
helper can still withhold the arm (for example when the main checkout's or the
base branch's copy says `false`, or a CI hold or no-arm marker applies). The PR
then stays open, and that is not a failure.

```bash
PR_NUMBER=$(gh pr view --json number -q .number)
REPO_ROOT=$(git rev-parse --show-toplevel)
HEAD_SHA=$(git rev-parse HEAD)
FINALIZE="$HOME/.claude/scripts/prep_pr_finalize.py"
if "$FINALIZE" check-automerge-allowed --repo-path "$REPO_ROOT"; then
  ARM_JSON=$("$FINALIZE" arm-automerge "$PR_NUMBER" --repo-path "$REPO_ROOT" --head-sha "$HEAD_SHA")
  arm_status=$?
  echo "$ARM_JSON"
  # 0 armed/merged | 1 failed after bounded retries | 2 invocation error | 3 seam refused
  case "$arm_status" in
    0) ;;
    3) echo "Auto-merge withheld (reason above); leaving PR #$PR_NUMBER open." ;;
    *) echo "BLOCK: arm-automerge failed (exit $arm_status) for PR #$PR_NUMBER; see JSON above" >&2; exit 1 ;;
  esac
else
  GATE_STATUS=$?
  if [ "$GATE_STATUS" -ne 1 ]; then
    echo "Auto-merge gate failed unexpectedly (exit $GATE_STATUS): BLOCK." >&2
    exit 1
  fi
  echo "Auto-merge withheld (reason above); leaving PR #$PR_NUMBER open."
fi
```

Never run `gh pr merge` directly here: it skips the helper's refusals (config
copies, CI hold, no-arm marker) and the pin to the verified head commit.

## Step 5: Register the PR monitor

```bash
PR_NUMBER=$(gh pr view --json number --jq .number)
REPO=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
REPO_PATH=$(git rev-parse --show-toplevel)
HEAD_SHA=$(gh pr view --json headRefOid --jq .headRefOid)

~/.claude/scripts/review_monitor.py register "$PR_NUMBER" \
  --role author --repo "$REPO" --repo-path "$REPO_PATH" --sha "$HEAD_SHA"
```

Prints one JSON line on success. Registration is advisory: report a failure, do
not block on it.

## Step 6: Finalize verification

```bash
~/.claude/scripts/prep_pr_finalize.py verify --json
```

Print the JSON verbatim. If the script exits non-zero, BLOCK with it. Auto-merge is
informational here because this call does not pass `--require-automerge`.

## Failure modes

- **Push fails (diverged):** BLOCK. Rebase or merge the base first; never force-push.
- **PR creation fails:** BLOCK with the `gh` error verbatim.
- **Finalize verification fails:** BLOCK with the JSON. No fallbacks, no silent retries.
