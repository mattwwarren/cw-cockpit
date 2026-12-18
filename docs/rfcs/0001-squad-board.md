# RFC 0001 — Squad board in cockpit

## Summary

Open **Squad board** from the new-tab menu. Find the client that needs help, select a creature or its ticket row, and reach the responsible orchestrator even when the worker has no terminal. Reopening the board finds the same pane. It can live beside a terminal and comes back in the saved layout.

Cockpit owns presentation. The home art service supplies the initial board pack and optional ticket-specific families. A machine with an empty cache still gets an actionable queue. Keep the current rail during evaluation and retire pygame in a later change after parity.

## Motivation

Cockpit already pays for the four reads and maps daemon surfaces. A second display would duplicate polling and require window switching. The rail is of limited use to the operator when workers run headless. A parent link can answer who owns this work, but a session name or a shared client cannot. A single pane bounds the number of canvas loops per window.

The existing remote design assumes a committed pack beside the display. The actual board pack is about 2.2 MiB, with eight families, four forms each and a background. The larger themes tree includes display-case material. A minted-family endpoint alone cannot bootstrap a fresh installation.

## Design

### Epic I — Queue truth and deterministic motion

Build one board snapshot from the shared feed. Keep rail semantics intact. Carry terminal evidence through the join, preserve tickets during outages and separate queue transitions from browser refreshes. Port the visualizer's pure decisions and state machines with a display-free replay so motion can be reviewed independently of drawing.

### Epic II — A single actionable board pane

Ship the usable list first. Give attention, client gates and ticket details the same meaning on canvas, keyboard and phone. Link to verified sessions, reuse pane movement and persistence, and measure the cost of a busy board alongside many terminals. Keep the rail for stand-alone sessions and as a fallback while evaluating replacement.

### Epic III — Downloadable board art

Run the home service in agentic-dev-squad. Add read-only distribution of the published board pack to the approved mint protocol. Cockpit owns configuration, download, validation and cache. Only the server knows how to produce a creature. Develop both sides against the wire contract, then prove interoperability before declaring parity.

## Phasing

One delivery sprint. Start independent work together and release each dependency only after its owning PR merges. The external server can start immediately. Its integration blocks final acceptance, never local development against fixtures.

| Wave | Queue and motion | Interface          | Art                         |
| ---- | ---------------- | ------------------ | --------------------------- |
| 0    | A1 feed          | B1 divider         | C1 home server, C2 download |
| 1    | A2 rules         |                    | C3 minted cache             |
| 2    | A3 moments       | B2 singleton list  |                             |
| 3    |                  | B3 session actions |                             |
| 4    |                  | B4 canvas          |                             |
| 5    |                  |                    | C4 evolution swap           |
| 6    |                  | B5 parity          |                             |

## Resolved decisions

Binding until contradicted by code at ticket hardening. Product direction changes require operator review.
- **D-1 — One pane.** One logical board per cockpit window, keyed board:main. Reuse the note event and registration pattern, fixed identity, new-tab menu and a registered Show squad board action (Ctrl+Shift+O, Cmd+Shift+O on Mac, check collisions). Reinvoke to reveal and focus it. First valid saved occurrence wins across all tabs, collapse empty branches. It moves, splits and closes like a non-terminal and yields grouping to work panes. Use pane.dispose for idempotent teardown. Closing stops board work and leaves sessions running.

- **D-2 — Operator workflow.** Select a ticket by click, touch or native row button. Show inline details with Open orchestrator first and Open worker separately when supported. Keep selection, scroll and focus through updates, announce loss once and return focus to the next surviving row or heading. Never auto-attach on selection. Focus existing panes anywhere, else open a right split when both children can retain 360 CSS px, otherwise a new tab. The board command returns to the selection. Keep the rail pending a later review of stand-alone session coverage.

- **D-3 — Verified ownership.** On the server join the current live peek session to exactly one matching cw worker and follow parent_session_id to a unique active, idle or backgrounded is_orchestrator=true row. Reject self, conflicting reverse membership, duplicate or dangling links. A parent can serve multiple clients. Never guess from name, lane, path or a previous task session. Expose a minimal relationship state and separate surface refs. A verified parent without a surface still gets a label. Revalidate freshness, identity and isAttachable against current agents at activation. Never send a cw ID to attach. Missing surface alone cannot prove headless execution.

- **D-13 — Manual fallback.** For workers without usable linkage, offer Link orchestrator in details. Let the operator choose an open work terminal or Claude pane by tab and pane label. Show “Linked by you” per client with Change and Unlink. Keep this window-local and ephemeral. Focus only the same still-open pane object, clear on close, replacement or reload and never start a process. Verified cw ownership takes priority. A conflicting manual shortcut stays separately labelled and never silently replaces a verified owner.

- **D-4 — Snapshot identity.** Reuse /api/cw, shared caching and clients including ticketless gates. Add only terminal (ticketId, client, status, disposition) evidence and link fields. Stamp accepted roster refreshes with a server-instance ID and monotonic sequence, distinct from generatedAt. Publish a settled tasks/peek pair once per refresh generation, retaining both last good inputs through partial failure. Ignore late responses. Failed sources carry their own stale labels. On loss of either roster source show available data with uncertainty, hold destructive transitions and disable unverifiable actions. Rebase without motion after a gap, cold start or restart. Status and session failures alone never erase tickets.

- **D-5 — Deterministic step.** Key every event and book by (ticketId, client), sort by Unicode code point in source tuple order, inject one monotonic seconds clock and use no RNG. On a new healthy generation read WaitLedger.previousBacklog before backlogOf, diff once, update legends and moments from that same diff and both snapshots and sets. Never duplicate the ledger's backlog or read the cw log. Repeated paints only sample frames. Default transit 150 s exceeds cw's 30 s default. Document COCKPIT_CW_TICK_S for overrides and use max(150, tick + 1) with positive finite validation. Pending eggs never fold, stage changes restart waiting. Only completed crowns for 90 s. Freeze departure x from actual prior visible placement or centre.

- **D-6 — Rendering.** The feature controller owns lifecycle, decoded assets and the current immutable scene. The painter only consumes that scene, palette and target context. Use 640×360 logical coordinates, aspect fit with letterboxing and capped device scale of 2. Share final body bounds with hit testing, invert the viewport transform and pick topmost visible live identity. Provide equivalent DOM actions for tiny or overlapping bodies. Preserve six bands, stage/tally and roster inspection, ghost, wear, gates, interactions and legend sky. Never infer gait or size from pixels.

- **D-7 — Interface gate.** Follow AGENTS.md and ui-change for every public change. Write failing node tests for pure lib decisions and failing launchCockpit flows before UI code. Use lib ← core ← features ← app, page events outside the existing cycle, tokens.css for raw visual values, linked component CSS, no suppression or budget increases. Keep sources ≤400 lines and shrink ratcheted files. Document new conventions in UX-CONVENTIONS.md with their tests. Exercise keyboard and touch, visible focus, 24 px targets, light/dark AA contrast and assertAccessible on each new state. Inspect affected pnpm test:e2e screenshots, report gaps and pass scripts/ci-local.sh without axe exceptions.

- **D-8 — Base distribution.** Home serves GET /v1/board/index.json with schema 1, revision and sorted files [{path,bytes,sha256}]. Revision is SHA-256 of UTF-8 lines “path TAB decimalBytes TAB lowercaseDigest LF” in ASCII path order. GET /v1/board/<revision>/<path> serves immutable indexed bytes only. Allow manifest.json, background.png, and each declared family’s metadata.json and 0.png through 3.png. Export a sanitized manifest and only generator_version, render_profile, stage_gaits and size_multiplier from sidecars. Hash those exact published bytes. Exclude provenance paths, prompts, client pins and display-case assets. Snapshot at server start. On version loss refresh index once.

- **D-9 — Disposable art cache.** Only Node reads COCKPIT_ART_URL. An unset or invalid trusted HTTP(S) origin disables art without I/O. Keep D-8 and the existing transport and validation limits. No credentials, query, fragments, redirects, browser-selected destinations, local packs or bundled sprites. Allow four transfers at once, 15 s per response, 64 families, 1 MiB JSON, 4 MiB PNG, 64 MiB per pack, 256 px sprite edges, a 640×360 background and 20 million decoded pixels per pack.

  On demand, share one refresh promise per configured cache. Store ordinary files under a private OS user cache directory keyed by canonical origin hash. Derive blob names from validated SHA-256 digests. Write temporary siblings and rename. Publish index.json last after checking every descriptor, manifest, sidecar and PNG. A failed download leaves the last good index in place. Bound and validate offline reads, reject symlinks and escapes, and treat missing or corrupt files as cache misses. Keep the queue usable with silhouettes. Serve only verified indexed bytes through exact host- and token-checked routes with explicit MIME and nosniff. Never widen /m.

  Clean up obsolete files opportunistically after successful refresh. Aim for 256 MiB per origin across base and minted art. Preserve current content and allow temporary overage or failed cleanup. A racing process can cause a miss. Refetch on later demand. No database, persistent locks, journals, reader registrations, disk reservations, background sweeper or cross-process recovery protocol. The server owns the originals. This policy supersedes earlier C2 storage plans, including #74, #78 and #81–83. Keep the browser bitmap limit at 64 MiB per window including silhouettes, decode lazily and release unused handles.

- **D-10 — Live art.** Only for fresh active identities while visible and configured. Node derives the 16 lowercase hex alias from the first eight bytes of SHA-256 of UTF-8 client:ticketId. Select the profile using those bytes as unsigned big-endian modulo ordered defaults, with integer precision. Send only alias and allowlisted profile. POST /mint/<alias>?profile=<profile> returns 200 already settled (check state for ready versus failed), 202 accepted, 400 invalid or 503 full. GET /family/<alias>/status reports queued, minting, ready or failed and nullable reason. GET /family/<alias>/{metadata.json,0.png…3.png} serves finished assets only. No network in draw. No regeneration of committed art or service calls in tests.

- **D-11 — Swap.** A separate deterministic ArtBook is the only additional history for live art. Download completion only stages a fully decoded candidate. At the next eligible Evolved with an actual EVOLVE pose, bind outgoing and incoming families to that transition identity and destination render tier. Switch under whiteout, retain through hold and reveal. Never swap on arrival, hatch, devolution, repeat paint or an already-running flash. Reduced motion commits at that same event without a flash. Keep departure art through exit, then prune. Keep the selected base revision stable in the open pane. Retain decoded art within budget and use silhouettes for missing bytes until reopen. This requires no disk pin. Apply the same family selection to idle, static and posed draws.

- **D-12 — Ownership.** C1 is an external dependency tracked here for the milestone. Route implementation and PR exclusively to agentic-dev-squad in a separate checkout. Never enqueue C1 against cockpit. Use only the home portion of December 7 Task 6 and its server checks plus D-8. No pygame client tasks, generator redesign, committed art regeneration, cw changes, panel deletion, manifest cleanup or visualizer retirement in this sprint.

## Tickets

### A1 — Preserve terminal outcomes and verified session links

- **Epic:** I
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Extract projection from cw_feed.mjs and lower its ratchet. Keep the rail contract and process count stable.
- **Scope:** D-3, D-4, D-7
- **Acceptance:**
  - Prove terminal precedence over residual peek, high-water, attempts, signoff completion, cancellation, duplicate IDs across clients and ticketless blocked clients.
  - Test generation ordering, retained data, stale sources, recovery and session-only refresh. Cover absent, stale, ambiguous and verified parents in pure join tests.
  - Use existing captures or add redacted real captures only. Never fabricate a cw fixture. Record any unavailable positive live linkage.

### B1 — Expose split positions to assistive technology

- **Epic:** II
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** A board beside a session would hit the documented critical separator finding. Fix the shared divider first.
- **Scope:** D-7
- **Acceptance:**
  - Reproduce with a full split axe scan. Synchronize aria-valuenow as a percentage on creation, restore, drag, keyboard change and clamp in both orientations.
  - Keep keyboard resizing, focus and final terminal row intact. Remove the resolved Known gap with the passing scan.

### C1 — Track home pack publishing and bounded mint service in agentic-dev-squad

- **Epic:** III
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** External implementation in agentic-dev-squad scripts/art_server.py and cw-monsterd tests and docs only. Link its PR here. Use the approved stdlib LAN service and existing pack builder.
- **Scope:** D-8, D-10, D-12
- **Acceptance:**
  - Validate routes, aliases and profiles, deduplicate jobs, bound pending jobs at 20, run one board-through-mega worker, check optional services and suppress failed retries until restart.
  - Use isolated cache and staging roots, builder resolve/write and atomic publication. Test incomplete write, invalid provenance, restart, failed services, queue saturation, safe read-only pack export and digest agreement without sockets or live models.
  - Document trusted-LAN binding, startup and operator smoke. Pass generator ruff, format, mypy and pytest. No pygame edits.

### C2 — Download and serve a verified base pack from the user’s art server

- **Epic:** III
- **Wave:** 0
- **Sprint:** 1
- **Depends on:** none
- **Context:** Reuse #73 transport and validation. Implement the file cache in #79 and a thin API adapter in #75. Keep server.mjs within budget.
- **#79 cache interface:** The #75 adapter owns one `createBoardArtCache({ artUrl?, transport?, cacheBase? })` instance per server. `index()` returns a verified schema-1 index or `null`; call it before `read(revision, path)`, which returns verified bytes or `null` and never fetches. An aborted publication or same-revision missing blob is retried on the next `index()` demand. Construction and disabled origins perform no cache I/O.
- **Scope:** D-8, D-9
- **Acceptance:**
  - Test disabled and invalid origins, cold start, warm offline use, origin switch, interrupted update, concurrent demand, corrupt or missing files and best-effort cleanup with temp roots.
  - Reject escapes, symlinks outside root, malformed lists, bad MIME, oversized content and unauthorized requests. Verify a shared digest vector with C1. Document configuration and recovery. Wire behind server.mjs host/token checks via a separate root handler.
  - Validate four ordered board forms, known gait keys and finite family scale in [0.75,1.25]. Missing legacy values mean static and 1.0. Reject incompatible current metadata.

### A2 — Port board rules, layout, waiting and legends

- **Epic:** I
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** A1
- **Context:** Adapt feed clients into pure public/lib/board modules. Reuse attention and lane-cap decisions. Port source rule tests independently of image loading.
- **Scope:** D-4, D-5, D-7
- **Acceptance:**
  - Test STOP over PEEK over gates over idle, pending egg tiers, regression ghost, exact attempt counts, stale snapshots, sorted diff, terminal evidence and 90 s expiry.
  - Pin six bands, crowded placement, roster and tally lookup, wait threshold boundaries, equal fresh polls versus cached reads, stage reset and backlog count conservation.
  - Test four-form collapse floor(tier × 4 / 6), exact idle phase from source length-prefixed identity, ten gait profiles and rounding ties.

### B2 — Open and restore one board with an accessible ticket list

- **Epic:** II
- **Wave:** 2
- **Sprint:** 1
- **Depends on:** A2, B1
- **Context:** Register before restore, extend kind validation, tab grouping and the menu, and publish cw and agent poll events. Build the list as the first usable board surface.
- **Scope:** D-1, D-2, D-4, D-7
- **Acceptance:**
  - Prove rapid reopen, duplicate saved leaves, move, split, swap, reload, close and reopen leave one owner and no extra polls. No session required to restore.
  - Show client, ticket, stage, condition, attention, waiting, attempts and details with keyed semantic rows. Preserve focus and scroll. Test loading, empty, partial, stale, disconnected, missing art and recovery on phone and desktop.
  - Reuse A2 rules for all projections. List stays available alongside canvas and leads at narrow widths. Avoid per-frame DOM churn.

### C3 — Fetch minted families into a bounded local cache

- **Epic:** III
- **Wave:** 1
- **Sprint:** 1
- **Depends on:** A1, C2
- **Context:** Drive Node work from a visible-board lease (15 s heartbeat, 45 s expiry) and server-known tickets. No public mint proxy. Reuse the base cache validator.
- **Scope:** D-4, D-9, D-10
- **Acceptance:**
  - Test exact alias and profile vectors, request privacy, per-alias single flight, timeouts, capped backoff on 503 and transport loss, terminal failures and no retries on invalid requests.
  - Expire leases on hide, close or lost heartbeat. Ignore departed and wrong-origin deliveries. Publish only after all four PNGs and metadata validate. Prove offline reuse and keep already decoded frames usable through disk cleanup.

### A3 — Port moments and replay complete transitions without a display

- **Epic:** I
- **Wave:** 2
- **Sprint:** 1
- **Depends on:** A2
- **Context:** Port agentic-dev-squad at 2b3c5e4, src/agentic_dev_squad/moments.py:547, app.py:49 and scripts/capture_moments.py:95. Advance only on fresh generations. Return immutable frame samples with time, keyed poses, interactions, aged legends, placements and backlog. Split pose sampling, transitions, interactions and book orchestration. Keep authored replay vectors separate from captured CLI fixtures.
- **Scope:** D-4, D-5, D-7
- **Acceptance:**
  - Replay transitions_demo.json via a pure Node harness with injected clock and 3 s replay transit. Check walk, whiteout, held cocoon, release, reveal, fold and unfold at boundaries and between polls. Store the source demo under test/replay/ and pass through the shared parser. Use seven polls 2.25 s apart and nine samples each at 0.25 s intervals (63 frames). CH-1 remains white at 2 s then reveals over 0.6 s on running. LC-1 folds at poll six and unfolds at seven.
  - Separate advance from sample(now). Filter expired body, frozen pose, pulse, interaction and legend outputs between polls without mutating history. Prune on advance. Hold through gates, release only on running. Interrupt from current sampled pose.
  - Verify nine moment kinds, independent PULSE during EVOLVE, at most one prior visible same-client same-tier neighbor by horizontal centre distance with stable identity tie-break, event precedence over repack, duplicate IDs, interruption, expiry and no cold-start or stale animation.
  - Compare sorted frames across fresh processes and reordered input. Demonstrate a failing mutation removing the running-only release guard, then restore it. Provide sampled frame output for B4.

### B3 — Show verified orchestrator and worker actions on ticket details

- **Epic:** II
- **Wave:** 3
- **Sprint:** 1
- **Depends on:** B2
- **Context:** Reuse ticketView, isAttachable, pane keys, openSession focus behavior and insertSplit. Bind both list and later canvas to the same selection action.
- **Scope:** D-2, D-3, D-13, D-7
- **Acceptance:**
  - Test verified parent with surfaceless worker, both targets available, no linkage, stale sessions or agents, detached target, changed identity and unsupported surfaces. Report missing data honestly.
  - Prove manual linking with a surfaceless worker, conflicting verified ownership, move, close, key reuse, unlink and reload. Verify a link cannot leak to another client.
  - Exercise keyboard and touch, repeat open, existing tab focus, split versus narrow tab, failure feedback and return to the selected board row. Preserve rail and terminal key behavior.

### B4 — Paint the board from immutable frames and stop hidden work

- **Epic:** II
- **Wave:** 4
- **Sprint:** 1
- **Depends on:** A3, B3, C2
- **Context:** Port agentic-dev-squad at 2b3c5e4, src/agentic_dev_squad/render.py:419,869–1108 into pure lib scene geometry and feature asset, layer, body and scheduling modules. Consume A3 samples and C2 cache handles. Bind canvas and DOM to one projection. Resolve tokens and decode assets outside paint.
- **Scope:** D-1, D-2, D-5, D-6, D-7, D-9
- **Acceptance:**
  - Compare sampled replay scenes and inspect rendered captures for walk, flash, hold, reveal, folding, crowding, interactions and legends. Assert co-located bodies remain distinguishable and wear marks visible independently of squad #253. Use a test-only temporary cache and replay harness, separate from production and captured cw JSON.
  - Paint static, posed then departure or FOLD bodies. Suppress other backlog poses. Hit test last painted fitted bounds in reverse order, excluding letterbox and departures. Four same-client finalize STOP bodies remain selectable. Check scale 0.75 and 1.25 and attempts 0/1/9 yielding 0/1/8 visible pips with exact list counts.
  - Test identical scene after unrelated paint, scaled pointer mapping, roster and tally inspection, live selection while moving, no ghost activation, no art fallback crash and no inaccessible information.
  - Cap visible scheduling at 30 fps. Cancel on hidden tab, hidden document, zero area and disposal. Reduced motion or absent art gets no loop or flashes. Redraw on data, resize and one-shot expiry. Discard late asset callbacks after disposal.
  - Test explicit cancellation with an injected scheduler. With rail closed and a positive visible control, verify zero hidden board callbacks and paints and <15 style recalculations/s over 3 s after 500 ms settle. Include minimize and single-loop resume. Browser throttling alone cannot prove cancellation.

### C4 — Switch cached art only during the next evolution

- **Epic:** III
- **Wave:** 5
- **Sprint:** 1
- **Depends on:** B4, C3
- **Context:** Connect visible demand and ready deliveries to the board controller. Keep network, asynchronous decoding and art history outside the painter.
- **Scope:** D-5, D-7, D-9, D-10, D-11
- **Acceptance:**
  - Prove arrival before, during and after flash, prolonged hold, repeated destination tier, interruption, disappearance, reduced motion, cache hit on reopen and offline failure. No spontaneous swap.
  - Inspect old and new body, silhouette, gait and scale at sampled timestamps. Check the list and existing sessions stay usable through download and failure.

### B5 — Verify visual parity, accessibility and resource costs

- **Epic:** II
- **Wave:** 6
- **Sprint:** 1
- **Depends on:** C1, C4
- **Context:** Run a parity matrix on the integrated product. Parameterize private Xvfb and Electron content size. Preserve the default harness for other suites.
- **Scope:** D-1, D-2, D-6, D-7, D-12
- **Acceptance:**
  - Assert actual capture dimensions 1920×1080 and 2560×1440. Inspect both, phone width, split, crowded and long labels, both themes, zoom and keyboard paths. Record differences from the reference and disposition of both #253 cases.
  - Compare the same 24 idle terminals with board absent, visible, hidden and closed for three 30 s runs each. Record CPU, renderer RSS, JS heap, draw and style rates, poll counts and repeated open/close trends. Investigate sustained hidden work or unbounded growth before signoff.
  - Verify home-to-cockpit cold and warm cache interoperability using published test assets. Record live parent and actual workstation evidence or explicit gaps. Require operator parity signoff before separate pygame retirement.

#### B5 run evidence (ticket #70)

Integrated base `e9ef448ee7d15b64488535ddd1a5660fcc450aa1`, with the B5 worktree changes. The implementation commit is added by cw after the worker exits. Linux Xvfb on AMD Ryzen AI 9 HX PRO 370 (24 logical CPUs), kernel 7.3.1-1-default. The measured Electron renderer used a 1920×1080 native content window, dark theme and normal motion.
- Feed test `node --test test/board-cw-payload.test.mjs test/board-input.test.mjs`. The 1,000 completed-ticket fixture gave 84,017 bytes full and 328 bytes rail-only using the synthetic clock. The authenticated HTTP run gave 84,245 and 364 bytes (231.4× smaller; prior 3454951 observation 83,239 and 355). Both share the same four-source refresh and preserve terminal evidence.
- `test/e2e/board-render-lifecycle.e2e.mjs` reproduced 89 paints, 93 style recalculations and 89 hidden-attribute mutations in three seconds before the fix. After the guard, 88 paints, 4 recalculations and zero hidden mutations. Hidden board measured zero callbacks and paints with 3 style recalculations in three seconds. This agrees with the December 17 investigation (92 → 7, reverting to 96 recalculations).
- The explicit runner is `TMPDIR=/tmp node --test --test-timeout=900000 test/e2e/board-measure.mjs`. It is outside the automatic e2e glob. A short tmux socket path was needed in this headless worktree because the inherited TMPDIR exceeded the Unix socket pathname limit. The matrix uses one isolated app, 24 connected idle shells in one workspace, 10 running fixture tickets, a counted cw stub, an isolated Home fixture and 2 s settling at each measurement. It uses the synthetic 12-file `renderArtPack()` pack (revision `9cae7baffbf135d4617f07312faa62a7e31090ad30c8f5e941eba364fb047437`). The earlier experiment used the 42-file published pack.

Raw samples and per-state statistics are in `test-results/board-measure/metrics.json`. CPU columns are Electron percentCPUUsage for the actual renderer and sum for all Electron app processes. RSS is the renderer working set in KiB, heap is CDP JSHeapUsedSize in MiB. Draw and callback rates are equal in every window. Style is RecalcStyleCount/second. The final columns count art route requests and invocations of each of the four cw commands. All runs saw 6 cw, 10 agents and 6 terminal reads; absent/closed requested rail-only and visible/hidden requested full. The separate Xvfb and tmux processes are outside Electron CPU/RSS.

| State   | Run |      s | Renderer CPU % | App CPU % | RSS KiB | Heap MiB | Draws/s | Styles/s | Art reads | Calls/source |
| ------- | --: | -----: | -------------: | --------: | ------: | -------: | ------: | -------: | --------: | -----------: |
| absent  |   1 | 30.009 |          0.033 |     0.062 |  185416 |     9.03 |    0.00 |     0.57 |         0 |            1 |
| absent  |   2 | 30.011 |          0.017 |     0.051 |  183720 |     9.42 |    0.00 |     0.53 |         0 |            2 |
| absent  |   3 | 30.006 |          0.017 |     0.043 |  185924 |     9.91 |    0.00 |     0.53 |         0 |            1 |
| visible |   1 | 30.009 |          0.332 |     0.489 |  212632 |    11.43 |   29.52 |     1.23 |         2 |            1 |
| hidden  |   1 | 30.010 |          0.022 |     0.056 |  203740 |    10.45 |    0.00 |     0.50 |         0 |            1 |
| closed  |   1 | 30.007 |          0.018 |     0.049 |  203628 |    10.73 |    0.00 |     0.53 |         0 |            2 |
| visible |   2 | 30.008 |          0.324 |     0.486 |  216964 |    10.34 |   29.53 |     1.13 |        22 |            1 |
| hidden  |   2 | 30.008 |          0.033 |     0.067 |  204364 |    10.61 |    0.00 |     0.50 |         0 |            2 |
| closed  |   2 | 30.010 |          0.024 |     0.054 |  205148 |    10.31 |    0.00 |     0.53 |         0 |            1 |
| visible |   3 | 30.011 |          0.340 |     0.496 |  221084 |    11.50 |   29.56 |     1.23 |         2 |            2 |
| hidden  |   3 | 30.005 |          0.025 |     0.054 |  208976 |    10.46 |    0.00 |     0.53 |         0 |            1 |
| closed  |   3 | 30.006 |          0.031 |     0.058 |  207792 |    10.30 |    0.00 |     0.53 |         0 |            2 |

Per-state min / median / max (same units)

| State   | Renderer CPU %        | App CPU %             | RSS KiB                  | Heap MiB              | Draws/s               | Styles/s           |
| ------- | --------------------- | --------------------- | ------------------------ | --------------------- | --------------------- | ------------------ |
| absent  | 0.017 / 0.017 / 0.033 | 0.043 / 0.051 / 0.062 | 183720 / 185416 / 185924 | 9.03 / 9.42 / 9.91    | 0.00 / 0.00 / 0.00    | 0.53 / 0.53 / 0.57 |
| visible | 0.324 / 0.332 / 0.340 | 0.486 / 0.489 / 0.496 | 212632 / 216964 / 221084 | 10.34 / 11.43 / 11.50 | 29.52 / 29.53 / 29.56 | 1.13 / 1.23 / 1.23 |
| hidden  | 0.022 / 0.025 / 0.033 | 0.054 / 0.056 / 0.067 | 203740 / 204364 / 208976 | 10.45 / 10.46 / 10.61 | 0.00 / 0.00 / 0.00    | 0.50 / 0.50 / 0.53 |
| closed  | 0.018 / 0.024 / 0.031 | 0.049 / 0.054 / 0.058 | 203628 / 205148 / 207792 | 10.30 / 10.31 / 10.73 | 0.00 / 0.00 / 0.00    | 0.53 / 0.53 / 0.53 |

All 24 original tmux sessions remained connected before and after each window. The visible board averaged about 29.5 draws/s with a one-callback high-water. Absent, hidden and closed had zero callbacks and draws, with no hidden or closed art traffic. The second visible window included 22 art route requests, consistent with fixture art arriving while the board was visible. Source reads stayed at one or two invocations of each command per 30 s, consistent with the existing 20 s feed cache.

Natural post-close retention samples (RSS KiB, heap MiB, CDP node count, board window listeners, scheduled callbacks outstanding):
- initial baseline: 224104, 13.60, 3517, 0, 0.
- closed 1: 202248, 10.23, 4785, 0, 0.
- closed 2: 205200, 10.51, 5590, 0, 0.
- closed 3: 207808, 10.51, 4509, 0, 0.

DOM node count and heap fluctuated (nodes also increased between absent windows), and the third post-close sample fell below the first two in node count. The closed working set increased by about 5.4 MiB from first to third while the closed heap stayed near 10.5 MiB. The separate short retention control repeated the 24-terminal setup and collected garbage outside any timed window. `test-results/board-measure/retention-gc.json` shows baseline then three closures after collection: 3,103 / 4,290 / 4,291 / 4,290 nodes, 8.27 / 9.00 / 9.08 / 9.22 MiB heap and 186,336 / 217,136 / 220,392 / 219,060 KiB RSS. Board listener and queued callback counts returned to zero each time. The near-constant post-collection node counts and working sets after the first reveal explain the natural count fluctuation. The bounded runs cannot establish absence of every leak.

The fixture flows reuse `fakeRun`, `board` and `navigationCwResponse` for source and role evidence, `holdNextResponse` for delivery ordering, `startHomeFixture` and `renderArtPack` for indexed bytes, `openShell`, `pressNativeKey` and `paneInfo` for terminal/keyboard flows, and the existing board listener probe. `board-parity-kit.mjs` shares the extracted scheduler/paint probe, counted source stub, and optional `COCKPIT_PARITY_PACK` input between parity, lifecycle and measurement tests.

The focused `board-poll.e2e.mjs` flows passed. The real route returned rail-only data before reveal and after close, and full data including restored background tabs. Held full and rail-only reads crossed close/reopen, an obsolete full response was discarded, same-generation recovery seeded the board without a completion legend, and a subsequent authoritative completion removed Ticket 67, announced the departure, recovered heading focus and displayed the completion in the sky and legend. Opened `test-results/board-poll/board-gap-{loading,recovery,departure}.png`. The loading banner stayed visible over stale selected rows and an empty field, with verified actions disabled. Recovery restored the actor and selected disclosure, and actual completion showed the legend. Axe scans for all three states passed.

Both native-size focused flows passed with the 1920×1080 and 2560×1440 PNG IHDR dimensions asserted at DPR 1, along with native BrowserWindow and browser dimensions. On each run, cold Home served one index and 12 indexed blobs, warm reopen plus explicit verification served three index requests in total and still only 12 blobs, then a separate Electron launch with Home closed served the same revision and every byte through the real art routes and drew the scene. No published bundle was present under the worktree, so these are wire and cache results using synthetic art.

Opened `test-results/board-parity/native-{1920x1080,2560x1440}.png`, `split-{1920,2560}.png`, `phone-{1920,2560}.png`, `zoom-{1920,2560}.png` and `offline-{1920,2560}.png`, and `test-results/board-measure/visible.png`. The six bands kept aspect fit, wear and ghost marks were visible, native roster buttons exposed client counts, long client and historical role labels wrapped in the selected disclosure, and the blue focus outline was visible in both themes. Several 1920 split details extended below the scroll fold with the terminal independently usable. At 390 CSS px the field labels were very small, but the native row and disclosure stayed legible and operated via touch with no list-width overflow. Keyboard Enter opened the disclosure and roster, Control+= and Control+0 changed and restored zoom. The test exercised visible focus, 24 px bounds and light/dark axe scans for native, zoom, split, phone and offline states. The reference fixture has a black background and simple sprites; this visual comparison does not establish appearance with the published art.

Native zoom captures `zoom-native-{1920,2560}.png` were also inspected at the exact window sizes. The smaller Playwright screenshots at zoom crop to the CSS viewport, so the full BrowserWindow capture confirmed that the right-side labels and scrollbars were visible without clipping in both themes.

Both #253 regression cases were exercised with the existing deterministic replay using `node --test --test-name-pattern='replay' test/e2e/board-render.e2e.mjs`.
- Co-located actors: opened `test-results/board-render/replay-crowded-finalize-{left,right,dense,pulse}.png` and `replay-{overlapping-stop-pulses,distant-stop-pulse,evolve-stop-pulse,unfold-stop-pulse,impl-pulse}.png`. Left and right clusters overlap visibly and the dense band is crowded as intended. The replay asserted four individually pickable critical STOP bodies at each sampled gait time, both decoded sizes (41 and 68 logical px), all four critical rings and changing painted bounds. Disposition: fixture regression passes for topmost picking with the integrated painter. The published pack and workstation are still needed for operator visual parity.
- Wear pips: opened `replay-egg-wear-0.75.png` and `replay-egg-wear-1.25.png`. The eight discrete pips fit under the second egg in both images and were counted independently of actor overlap. The existing live fallback and keyboard backlog captures showed nine attempts in the native row, and the backlog test asserted the exact text. Disposition: capped visible wear and exact DOM attempts pass in the fixture.
- Also opened `replay-{flash,fold,hold,interaction,legend,reveal,walk}.png`, which show the ghost/ring, phased whiteout, interaction mark, sky legend and movement within the same six bands. Replay drives the painter directly over the isolated app canvas, so the outer Loading banner belongs to that test harness. The separate live flows passed for keyboard roster/backlog inspection, canvas and phone picking, missing forms, warm and late live-art delivery and reduced motion. The corresponding `board-render-*.png` and `test-results/board-live-art/*.png` were opened. The wider DOM controls provide the equivalent action when the crowded sprites or phone-stage lettering are small.

The unit and structural checks from `scripts/ci-local.sh` passed on the retry (905 passed, four existing macOS/live skips, zero failures). The first run needed a writable npm cache and an isolated writable tmux socket directory. The next full e2e run was terminated by SIGTERM during the board live-art suite before the gate printed its conclusion. All board-specific e2e test cases reported passing results across the partial full run and focused reruns. The focused reruns covered replay, cache, polling, lifecycle, live art, manual links, all 17 navigation cases and all nine pane cases. Opened the board-art-outage, board-connection, board-list, board-manual-link, board-navigation, board-pane and board-render-lifecycle screenshots. The selection/focus and scroll-anchor captures show the surviving row and heading recovery, failure banners distinguish partial/stale/transport conditions, and the narrow session controls wrap and remain scrollable. Some older action-feedback captures require vertical scrolling to read the complete message. The cw implementation gate will run the full suite separately under the stage contract. The local run did not establish GATE PASSED. No axe exceptions or gate-budget changes were added.

The subsequent FINALIZE gate at `38676e8c933ef5a5a45673bfa195ac12ba623019` failed in `test/e2e/notes.e2e.mjs:47` on a note filename assertion. The existing `savedFile` helper in `test/e2e/note-flows.mjs` can select the temporary file created during the atomic write in `notes.mjs`. The captured gate error truncates the filename, so the precise suffix is unavailable. Both files predate B5 and are outside its approved scope. The branch retry retains the explicit HTTP `board=0` contract from the plan and removes the dynamic loading of browser validation code from the server. The HTTP regression checks the opt-out and full responses (including explicit `board=1` and an empty parameter) over the same shared feed.

Operator parity approval, actual workstation rendering, real Home/published pack, live cw parent sessions, macOS shortcut mapping and screen-reader output remain pending. Pygame retirement remains separate.

## References

- `cw_feed.mjs:171` — high-water and attempts already projected. Lines 243–278 join surfaces and discard terminal rows. Lines 456–480 retain cached data and stamp responses.
- `server.mjs:103` — shared 20 s default cache. Line 288 gates API access.
- `static-modules.mjs:1` — keep the public module allowlist unchanged.
- `public/features/polling.js:33` — sole browser cw poll, every five seconds.
- `public/lib/sessions.js:3` — attachable background predicate and ticket view at line 29.
- `public/core/pane-kinds.js:21` — restore registry.
- `public/lib/kinds.js:27` — saved kind validation.
- `public/features/notes.js:266` — registration and page event pattern.
- `public/features/menu.js:221` — new-tab menu extras.
- `public/features/tab-groups.js:51` — work pane precedence.
- `public/features/persistence.js:68` — registered restore path.
- `public/features/tabs.js:157` — openSession currently creates a tab on a miss.
- `public/features/splits.js:10` — ratio updates, separator at 67 and insertion at 98.
- `test/e2e/idle-motion.e2e.mjs:54` — style metric alone cannot detect canvas-only work.
- `test/e2e/display.mjs:62` — fixed 1280×800 display.
- `agentic-dev-squad/src/agentic_dev_squad/app.py:49` — advance ordering at 2b3c5e4.
- `agentic-dev-squad/src/agentic_dev_squad/diff.py:92` — terminal join, sorted diff. Preserve both identity fields even for devolution and condition events where Python loses client.
- `agentic-dev-squad/src/agentic_dev_squad/waiting.py:166` — ledger owns settle idempotence.
- `agentic-dev-squad/src/agentic_dev_squad/legend.py:85` — completion rule.
- `agentic-dev-squad/src/agentic_dev_squad/moments.py:547` — update order, hold release and interactions.
- `agentic-dev-squad/src/agentic_dev_squad/render.py:419` — draw layers, ghost and wear at 911.
- `agentic-dev-squad/src/agentic_dev_squad/theme.py:191` — digest selection and metadata validation.
- `agentic-dev-squad/scripts/build_theme_pack.py:454` — absent paired profile allowed. Resolve and write at 604 and 698.
- `agentic-dev-squad/docs/superpowers/plans/2026-12-07-remote-live-art.md:1515` — profile query and home route contract.
- `claude-workspace/src/cw/cli/session_inspect.py:58` — full model serialization. Default list excludes terminal sessions.
- `claude-workspace/src/cw/models/session.py:92` — explicit orchestrator flag and parent at 157.
- `claude-workspace/src/cw/executor/codex.py:195` — Codex discards parent, as does opencode.py:202. Claude passes it through core.py:236.
- `claude-workspace/src/cw/dispatch/tick.py:554` — linkage conditional on dispatch parent.
- `claude-workspace/src/cw/models/orchestrator_config/orchestrator.py:44` — 30 s tick default.
- `claude-workspace/src/cw/reconcile/tasks/stale_gate.py:156` — dependency park watches an existing PR for a held task.

## Handoff Brief

**Authored:** 2026-12-12 at b3d26fb
**Exit:** 1 sprint block

### Decisions

D-1 through D-12 above are binding. The operator chose retirement after parity, a singleton pane, downloaded cache only, a configurable home server and useful orchestrator linkage. Selection before attach, manual links for missing ownership, environment configuration and keeping the existing panel during evaluation are technical choices.

### Footprint review after #88

- Ordinary terminals should pay no board rendering cost. At 3454951, public/features/board.js prepares the pane at startup and redraws on hidden updates. In B4, initialize on restore or first reveal and defer hidden DOM and canvas work. Preserve freshness and selection on resume.
- cw-board.mjs currently projects terminal history onto every shared poll. In B5, measure the closed-board response with a large completed history. Keep the existing shared poll, omit board-only payload when unused and rebase on gaps. Preserve the rail and evidence for observed departures. Avoid another timer or cw process.
- The unmerged #81 branch added 2,789 production lines before serving a single image. Keep C2 small enough to review as one cache module and a separate route adapter. Revisit the design if it starts to require storage infrastructure.

### Rejected approaches

- A fixed drawer competes with existing work surfaces. Multiple panes multiply animation cost.
- Bundling or reading a configured pack directory requires a separate distribution workflow.
- Inferring an owner from the client can send the operator to the wrong session. A worker-only click often leads nowhere.
- Polling independently or reading event logs adds work and permits diverging histories. Using response timestamps as queue generations folds parked creatures on cache hits.

### Evidence

See References. Installed cw 1.118.0 returned attempts, stage_high_water, status and disposition on all 727 task rows inspected. Its Session model has the parent and registration fields. The active list was empty, so live ownership coverage is unknown. Squad #253 remains open. Its two assertions require independent checks. No current board CPU or memory measurements exist here.

### Do not re-adjudicate

Keep the generator and pack builder in squad. No pygame client work from Tasks 1–5. No art regeneration by workers. No Phase 3 SSE investigation or Phase 4 orchestration redesign. Existing PR holds do not establish a pre-enqueue dependency scheduler. Review rail replacement after observing headless coverage. Retire pygame, relocate visual documentation, handle #253 and update workspace descriptions separately after parity.

### Orchestrator brief

- **Drives:** File the sprint block after approval. Treat C1 as an external tracker and link a squad-side server PR. Never run its code task in cockpit. Confirm merged prerequisites before each wave.
- **Gates:** Draft sweeps for A3 and B4 informed the acceptance tests. Harden A3 and B4 with /harden-ticket before enqueue, refreshing against merged dependencies. Prefer Sonnet 5.5 for these two over the current Haiku default where supported. Leave lane configuration untouched. Require local CI and screenshot review for each UI PR.
- **Terminal state:** B5 evidence reviewed, including unverified live conditions. Operator signs off parity before any retirement. Filing and hardening do not dispatch workers.

## Issues

Issues: [v0.2.0 — Squad board in cockpit](https://github.com/mattwwarren/cw-cockpit/milestone/1)
- Epic I #56 covers A1 #59, A2 #63 and A3 #66.
- Epic II #57 covers B1 #60, B2 #64, B3 #67, B4 #68 and B5 #70.
- Epic III #58 covers C1 #61 (external server), C2 #62, C3 #65 and C4 #69.
