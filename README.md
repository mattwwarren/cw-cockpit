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

## Not done yet

- cw enrichment (ticket, lane, stage, PR state, attention lamp) from
  `cw dev-queue tasks --json` / `cw queue peek --json` / `cw dev-queue status --json`
  (see agentic-dev-squad `source.py`); each call is a ~2s Python process, so
  cache server-side on a slow interval.
- Join key between cw rows and `claude agents` ids (cw stores the 8-hex short id
  as `Session.surface_ref`).
- Message box via `cw session send`.
- Markdown / HTML preview pane.
- Tauri or Electron shell once the spike answers the xterm.js question.
