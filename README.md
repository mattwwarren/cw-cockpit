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

## Security

The server can type into your agents. It binds 127.0.0.1, requires a random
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
