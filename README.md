# cw-cockpit (spike)

Browser cockpit over Claude Code background sessions. Question it answers:
can xterm.js host `claude attach <id>` well enough to build a real cockpit?

Persistence is not this project's job: the Claude background daemon owns the
sessions. Closing a tab detaches; the session keeps running.

## Run

    pnpm install
    pnpm start        # prints http://127.0.0.1:4777/?t=<token>

Open the printed URL. Left rail: `claude agents --json` (all sessions, polled
every 3s, grouped by cwd). Click a `bg` session to attach in a tab. `tty`
(interactive) sessions are listed but not attachable.

## Desktop window (no browser tab)

    pnpm desktop      # Electron window; runs its own loopback server on a free port

Same code on Linux and macOS. The window can only show its own origin; external
links open in the system browser. It needs `claude` and `python3` on `PATH`, so
launch it from a shell until a launcher/`.desktop` entry sets `PATH` for you.
The phone/LAN server is separate: `COCKPIT_HOST=<lan-ip> node server.mjs`.

Gotcha: Electron holds `ready` until an ESM entry finishes evaluating, so
`main.mjs` must not top-level-await `app.whenReady()` (it hangs silently).

## Launcher

A collapsible **workspace** sidebar shows the directory tree under `root`
(default `~/workspace`; one level loaded at a time, dot-dirs and `node_modules`
hidden, git repos tagged). There are no projects or workspaces as entities: the
directory layout is the model.
- click: expand / collapse
- double-click (double-tap): launch the **default** preset in that directory
- right-click / long-press / the `⋯` button: pick any preset

Presets live in `~/.config/cw-cockpit/config.json` (see `config.example.json`;
defaults are Claude, Codex, OpenCode and Terminal, and only the ones installed
here are enabled). `command` is an **argv array**, never a shell string; `null`
means your login shell. Edits apply the next time you open a menu. Bad config
never locks you out: problems become warnings in the sidebar and defaults apply.

Launched sessions are real interactive terminals (so Monitor and orchestrators
work), held by a **private tmux server** (`tmux -L cw-cockpit`, config in
`tmux.conf`). You never see tmux: no status bar, no prefix key. Sessions survive
closing the tab, restarting the app or server, and phone disconnects; they show
in the rail's **terminals** section. `x` there ends (kills) one; closing a tab
only detaches. Your own tmux server is never touched. Needs `tmux` installed.

Security: the browser sends only `{path, launcher}`; the command comes from
config. `path` is realpath-resolved and must stay inside `root` (no `..`, no
symlink escape). Terminals are shell access, so launching and attaching are
refused when bound to a non-loopback address unless `COCKPIT_ALLOW_LAN_LAUNCH=1`.

## Quality gate

One script is the merge gate, and CI runs the same one:

    scripts/ci-local.sh

In order, failing fast and naming the step: no suppression comments
(`@ts-ignore`, `biome-ignore`, `# noqa`, `# type: ignore`, ...), `uv lock --check`,
Biome (lint + format + imports, warnings are errors), `tsc` over all JS
(baseline), `tsc --strict` over the server modules (`tsconfig.strict.json`),
`ruff check`, `ruff format --check`, `mypy --strict` for `pty_bridge.py`, and
the tests. Needs node + pnpm, uv and tmux. Tool versions are pinned and were at
least two weeks old when added (`uv` resolution is capped by `exclude-newer` in
`pyproject.toml`); GitHub Actions are pinned to commit SHAs.

The browser script (`public/app.js`) and the tests are only checked in
non-strict mode for now; tightening them is tracked in #4.

## Security

The server can type into your agents and open shells. It binds 127.0.0.1, requires a random
per-run token on every request, rejects WebSocket upgrades whose Origin is not
itself, and only spawns for ids matching `^[0-9a-f]{8}$`.

## cw enrichment

`/api/cw` (token-gated) serves a joined view of the cw queue: per-client
attention (BLOCKED > NEEDS_YOU > FINE, an unknown `skip_reason` reads BLOCKED),
and per-ticket stage, lane, attempts, PR state and peek verdict. Sources, all
read-only: `cw dev-queue tasks|status --json`, `cw queue peek --json`,
`cw session list --json` (the bridge: cw session id -> `surface_ref`, which is
the id `claude agents` / `claude attach` use). Never poll `cw list` / `cw status`:
they run a full `reconcile()`.

Demand-driven: nothing runs unless a viewer asks, and N viewers share one
process per source per interval (`COCKPIT_CW_INTERVAL_S`, default 20, min 5).
Failed refreshes keep the last good data and mark the source; both ticket
sources down is an outage, never an empty board.

    pnpm test                 # unit tests on captured, redacted cw fixtures
    COCKPIT_LIVE=1 pnpm test  # also parse this machine's real cw output
    COCKPIT_SMOKE=1 COCKPIT_SHOT=/tmp/shot.png pnpm desktop   # window + screenshot

## Not done yet

- Message box via `cw session send`.
- Markdown / HTML preview pane.
