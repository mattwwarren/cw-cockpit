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
