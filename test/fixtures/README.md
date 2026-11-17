# Fixtures

`dev_queue_tasks.json`, `queue_peek.json`, `dev_queue_status.json` are copied
unmodified from `agentic-dev-squad/tests/fixtures/`. They are redacted real
captures of `cw dev-queue tasks --json`, `cw queue peek --json` and
`cw dev-queue status --json` (clients aliased `client-a`..., ids synthetic,
shapes preserved: nulls, absent fields and all).

They predate current cw. Live output has since gained keys (tasks: `gate_block`,
`operator_resolutions`, ...; peek: `pipeline_stage`, `stage_high_water`; status:
`effective`, `paused_lanes`, `pending_skips`). The parser reads only the keys it
needs and ignores the rest. Run `COCKPIT_LIVE=1 pnpm test` to check the parser
against the real current output on this machine.

Do not tidy these files or add invented rows. When live cw disagrees with them,
capture, redact the values, and add the new capture alongside.

`electron-darwin-Info.plist` is the unmodified `Electron.app/Contents/Info.plist` from the official
`electron-v45.0.0-darwin-arm64.zip` release (nothing to redact: it is a public file). The
launcher installer (`launcher-install.mjs`) rewrites keys in a copy of that bundle, and the test
checks every key and the icon file name against this capture. It was read from the zip, never
run. The same release's fuses were read to confirm a loose `Resources/app` folder is loaded
(`OnlyLoadAppFromAsar` and asar integrity are off). Re-capture when `electron` is bumped.

`claude_session_file.json` and `claude_session_file_background.json` are redacted real copies of
the per-process files Claude Code (2.1.3xx) writes to `~/.claude/sessions/<pid>.json`: one from an
interactive session inside a cockpit tmux pane (it has `tmux: "<session>:@window.%pane"`), one from
a background session (no `tmux` key at all). Ids, paths, names, pids and times are replaced; every
key, its type and its absence are kept. `session-records.mjs` reads only `pid`, `sessionId`, `cwd`,
`tmux` and `startedAt`. Re-capture when Claude Code changes the file.
