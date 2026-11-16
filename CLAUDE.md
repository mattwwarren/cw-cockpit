# cw-cockpit

Desktop/browser cockpit over Claude Code background sessions and the cw
dev-queue, plus a workspace launcher for agents and terminals. See `README.md`
for what it does; this file is only what is not obvious from the code.

Global standards (`~/.claude/CLAUDE.md`) apply and are not repeated here.

For interface development and review, follow [AGENTS.md](AGENTS.md), the
task-focused principles and acceptance checklist in [DESIGN.md](DESIGN.md),
[ARCHITECTURE.md](ARCHITECTURE.md) (module map, where code goes, the gates),
[UX-CONVENTIONS.md](UX-CONVENTIONS.md), and the `ui-change` skill
(`.claude/skills/ui-change/SKILL.md`). Any change under `public/` goes through
that skill; `ux-reviewer` is the read-only reviewer agent.

## Quality Gates

One script is the merge gate and CI runs the same one. Run it before every push:

```bash
scripts/ci-local.sh
```

It needs node + pnpm, uv and tmux. It fails fast and names the failing step.
GitHub Actions minutes may be unavailable on this account, so the local script is
the source of truth and the workflow is a thin wrapper.
- No suppression comments (`@ts-ignore`, `@ts-expect-error`, `biome-ignore`,
  `# noqa`, `# type: ignore`, ...) without explicit approval; the gate enforces it.
- Structure gates: every source file <= 400 lines (over-budget files in
  `scripts/size-budget.json` may only shrink); raw colours, `font-size` px and
  `z-index` numbers only in `public/styles/tokens.css`; layering `lib <- core <-
  features <- app`. `test/e2e/axe-allowlist.json` may only shrink. See ARCHITECTURE.md.
- The e2e step (`pnpm test:e2e`) runs the real Electron app on a private Xvfb plus
  one of `icewm` / `openbox`, with an axe-core accessibility scan. It writes
  screenshots to `test-results/<suite>/<name>.png` (git-ignored; `<suite>` is the test
  file name without `.e2e.mjs`); read them.
- Server modules (the root `*.mjs`: `cw_feed.mjs`, `launcher.mjs`, `server.mjs`, `main.mjs`, ...,
  and `public/lib/shortcuts.js`, which `main.mjs` imports) are `tsc --strict`. The browser modules under `public/` and the tests are non-strict for now (#4).

## Things that bite

- **cw fixtures are captures, not authored.** `test/fixtures/*.json` are redacted
  real captures of cw output. Do not tidy them or add invented rows; when live
  cw disagrees, capture, redact the values, and add the new capture.
- **Never poll `cw list` / `cw status`.** They run a full reconcile (git/gh work,
  takes a lock, can write state). Use the `--json` read commands in `cw_feed.mjs`.
- **cw session ids are not daemon ids.** `cw session list --json` maps a cw
  session id to `surface_ref`, which is what `claude agents` / `claude attach` use.
- **Electron holds `ready` until an ESM entry finishes evaluating**, so
  `main.mjs` must not top-level-await `app.whenReady()` (it hangs silently).
- **tmux `set-option` takes a target-pane**: the exact-session form is `=name:`,
  plain `=name` does not resolve. `attach-session` / `kill-session` take `=name`.
- **Always run tmux with `-u`.** Without a UTF-8 locale (CI runners, containers, a
  desktop-launched Electron app) tmux replaces every non-ASCII character in its
  output with `_`. It broke `list()` on the first CI run and would have mangled
  glyphs in attached sessions. The integration test runs the server with `LANG=C`
  so this cannot hide on a UTF-8 laptop. Also never split `-F` output on a control
  character: tmux 3.3 passes 0x1f through but tmux 3.4 (Ubuntu 24.04, the CI
  runner) prints it as the literal text `\037`. `LIST_SEPARATOR` is U+241F.
  To reproduce CI locally use an `ubuntu:24.04` container (tmux 3.4); a Debian
  one has tmux 3.3a and hid the second bug.
- **`public/` is served to anyone holding the token.** Every `.js`/`.css` under it is
  reachable at `/m/<token>/<path>` (token in the path so relative ES-module imports
  inherit it). Never put secrets or server-only code there.
- **Front-end assets are served at `/m/<token>/…`**, not by query string: relative
  ES-module imports inherit the token only from the path. Only `.js` and `.css`
  really inside `public/` are served. A new stylesheet needs a `<link>` in
  `public/index.html` using the `/m/__T__/` prefix; a new module is reached by import.
- **`COCKPIT_USER_DATA` redirects Electron's storage** (and `COCKPIT_DESKTOP_PORT=0`
  gives a fresh origin). Browser storage is keyed by origin, so without them a
  test or smoke run reads and overwrites the operator's saved layout. The e2e
  harness sets both; set them for any ad-hoc desktop run.
- **A hidden infinite animation is a CPU leak.** An element inside a closed `<details>` (or
  otherwise not compositable) still runs its CSS animation, on the main thread, restyling the
  whole document every frame; with dozens of panes that pinned a core while nothing on screen
  moved. Stop such animations where the element is hidden (see `details:not([open]) .dot.working`),
  and prove it with `RecalcStyleCount` (`test/e2e/idle-motion.e2e.mjs`). The e2e window composites
  what the operator's Wayland window may not, so measure the main-thread cost, not just looks.
- **Live data from the real window**: `COCKPIT_REMOTE_DEBUG_PORT=<port>` opens the DevTools
  Protocol on loopback (README, "Live diagnosis"). Ask the operator to relaunch with it rather
  than guessing from code; never leave it on in a launcher.
- **Launcher security**: the browser sends `{path, launcher}` and prompted values
  for configured argument placeholders; commands still come from config as argv
  arrays, and values stay inside those argv elements without shell expansion.
  Paths are realpath-contained in the workspace root; terminals are refused on a
  non-loopback bind unless `COCKPIT_ALLOW_LAN_LAUNCH=1`.
