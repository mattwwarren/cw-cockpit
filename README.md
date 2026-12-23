# cw-cockpit

A cockpit for agentic work, in one window:
- a workspace sidebar that launches agents (Claude, Codex, OpenCode) or plain terminals in
  any directory, each held by a hidden tmux so it survives closing the app;
- every Claude Code session on the machine, with the cw dev-queue's ticket, stage, lane,
  PR state and "what needs me" attention signal when cw is installed;
- the same UI served to a phone over the LAN (opt-in).

## Install (macOS or Linux, without cloning)

Needs Node 22.12+ (Electron's own minimum), **tmux 3.2+**, **python3 3.9+** (on macOS the system one from the Xcode
command line tools is fine), and `claude` (optional: its presets just show "not
installed" without it). On macOS: `brew install node tmux`.

    npm install -g github:mattwwarren/cw-cockpit
    cw-cockpit

or without installing: `npx github:mattwwarren/cw-cockpit`.

**A fresh install has no Electron binary.** Electron 45's package has no install script, so fetching
cw-cockpit (`npm install -g` or `npx`) does not download it, and `cw-cockpit --check` reports it
missing until something does; `--check` never downloads. `cw-cockpit` is written to fetch it itself:
on a launch from a terminal, or `--install-launcher` run from one, it runs Electron's own installer
(about 100MB, 10 minute limit). **That download has not yet been observed on a clean Mac:** the one
recorded run there (#18) saw `--check` report the binary missing, then fetched it by hand. If the
automatic download does not work for you, run the `node .../install.js` command that
`cw-cockpit --check` prints. A launch with no terminal (such as the Linux application-menu entry)
does not download, so after an install or update run `cw-cockpit` once from a terminal. Behind a
proxy, set `ELECTRON_GET_USE_PROXY=true` together with `HTTPS_PROXY` (Electron's downloader ignores
the proxy variables without it), or set `ELECTRON_MIRROR`. `ignore-scripts=true` in `.npmrc` does not
stop the launch-time download; to stop it, set `CW_COCKPIT_NO_AUTO_INSTALL=1` and fetch the binary
with that same command.

`cw-cockpit --check` prints what it found and exits non-zero if something required is
missing, with the command to fix it. Update by re-running the install; remove with
`npm rm -g cw-cockpit`.

**The two-week dependency rule covers the pnpm flow only** (this repo's lockfile and
`pnpm-workspace.yaml`). A git-URL install pins the top-level versions exactly, but the packages
below them (Electron's own dependencies, those of `ws` and xterm) are resolved fresh on your
machine at install time. Tracked in #11.

Verified here: packing the repo, then booting the server from a copy of exactly the packed files
in a hoisted layout and fetching every asset (an automated test); the launcher's checks with a
stripped `PATH`; the PTY bridge on Python 3.9 (the macOS system version) in a container.
**Only partly verified on a real Mac**: #18 records what was run and what is still open. Without `cw` installed the
Cockpit panel says "cw: unavailable" and terminals keep working (an automated test runs the app with
`cw` absent from `PATH`).

## Optional board art

Open the sidebar gear → **Launchers → General** and enter a trusted **Art server URL**
such as `https://art.example.com:8766`. Use HTTP or HTTPS, a host and an optional port
and trailing slash. Save, then quit and reopen Cockpit. This also works from the Dock
or application menu. Clear the field and restart to disable downloads.

The setting is `artServerUrl` at the top level of the launcher config. The process
environment variable `COCKPIT_ART_URL` overrides it, even when empty or invalid
(which disables downloads); the editor marks the field while it does. Restart a standalone server to pick up changes.
Cockpit contacts the origin only on authorized base-pack requests or visible-pane demand for fresh active
tickets. Ordinary startup and terminal use do not download art. A verified warm
cache remains available offline. When art is unavailable, the board uses silhouettes.

The index is schema 1 and lists every asset in ASCII path order. Each descriptor has
`path`, exact positive byte length, and lowercase SHA-256. Its revision hashes the
UTF-8 descriptor lines `path<TAB>bytes<TAB>sha256<LF>` in that order. Packs contain
7–322 descriptors and at most 64 families; JSON files are limited to 1 MiB, PNG files
to 4 MiB, and the pack to 64 MiB. Cockpit stores the verified pack under
`cw-cockpit/board-art/<origin-hash>` beneath absolute `$XDG_CACHE_HOME`, or the
platform cache directory (`~/Library/Caches` on macOS, `~/.cache` on Linux).

A visible board pane sends a same-origin JSON `POST /api/board-art/demand?t=<token>`
with `{"lease":"<lowercase UUIDv4>","visible":true}`. Each drawable, visible
epoch with a loaded base pack and fresh paired roster has a new lease ID.
The pane renews it every 15 seconds and releases it with `visible:false` on
hide, close or loss of roster authority. The server expires a lease 45 seconds
after its last renewal and starts with no leases after a restart. A new lease
may receive HTTP 429 when all 64 slots are occupied. Existing panes can still
renew or release. An unanswered renewal retires the lease after 15 seconds.
Failed renewals retry with a delay that grows from 15 to at most 120 seconds.

A valid demand returns HTTP 200 promptly with a body such as
`{"ready":[{"client":"alpha","ticketId":"42","alias":"4169cd04d087978f"}]}`.
A release, disabled art, or unavailable roster yields `{"ready":[]}`. For a ready
tuple still on the board, request
`GET /api/board-art/family/<alias>/<file>?t=<token>` with `metadata.json` or one
of `0.png` through `3.png`. A live family read returns verified local bytes or
HTTP 404. The pane stages all four decoded forms together and switches families
only at the next actual evolution's whiteout (at the event for reduced motion).
A delivery during an existing evolution waits for a later one. Missing bytes
use silhouettes or the current base family, and later visible heartbeats retry
incomplete deliveries. Cockpit handles Home's mint and status requests internally.
It backs off on service unavailability and falls back to base art for terminal failures,
ambiguous identities, or conflicting cached aliases.

Base and live art share a 256 MiB soft target per origin. Cockpit opportunistically
removes obsolete files after successful publication and may exceed the target to
preserve current content. Processes using the same cache can race and cause a
recoverable miss. A later eligible demand can download the missing art. Home
retains families by 64-bit alias. After total local cache loss, an alias collision
with a retained Home family can display the wrong decorative art.

To remove it, clear the setting, stop Cockpit, unset `COCKPIT_ART_URL`, and remove that board-art cache
directory under the applicable cache root.

## A Dock / application-menu launcher

`npm install -g` gives you a terminal command only. To get an app with the cockpit icon that you can
pin to the Dock:

    cw-cockpit --install-launcher      # remove with: cw-cockpit --uninstall-launcher

- **macOS**: creates `~/Applications/CW Cockpit.app`, a copy of this install's own `Electron.app`
  with the cockpit icon and a stub that loads the cockpit from the installed package. The cockpit's
  code is not copied, so upgrading the package in place needs nothing more, except when the upgrade
  bumps Electron: the app notices and says to run the command again. Moving the package needs the
  same. Open it from Spotlight or Finder, then right-click its Dock icon, Options, Keep in Dock. It
  is made on your machine, so it carries no quarantine flag and Gatekeeper never judges it; it is
  re-signed ad hoc, which Apple silicon requires after the edit. The new bundle is built and signed
  beside the old one and swapped in last, so a failed install leaves a working app alone, and the
  command refuses to touch an app of that name it did not make.
  An app opened from the Dock has no shell `PATH`, so it asks your login shell for one (an
  interactive login shell, 5-second limit, so what your `.zshrc` does runs once at launch) and
  merges it in; `tmux`, `claude` and `cw` from Homebrew are then found. If `tmux` or `python3` is
  still missing it says so in a dialog. The terminal command does the same only when it is not
  attached to a terminal, and never for `--install-launcher` or `--uninstall-launcher`.
- **Linux**: writes `~/.local/share/applications/cw-cockpit.desktop`, marked as ours (a file of
  that name that is not is left alone). Paths with spaces or shell characters are refused rather
  than written wrong. It bakes in the Node and package paths: run the command again after
  switching Node versions or moving the package.

The icon is characters, not a drawing: a terminal prompt as the nose of a jet. Edit
`assets/icon-art.txt` and run `scripts/make-icon.py` (needs `uv` and DejaVu Sans Mono; the outputs
are committed, so installing needs neither).

Verified against the real macOS release of Electron 45 (its `Info.plist` keys and its fuses, read
from the zip; see `test/fixtures/README.md`) and by tests on a fake bundle. **Not yet run on a
real Mac**: the copy, the ad-hoc signature and the first launch are the parts to watch.

## Run from a clone

    pnpm install
    pnpm desktop      # the Electron window (same as `cw-cockpit`)
    pnpm start        # server only: prints http://127.0.0.1:4777/?t=<token> for a browser

## Font

All of the app's text (the terminal, tree, tabs, menus, dialogs and form controls) uses
**Monaspace Neon**, bundled with the app (`public/fonts/monaspace-neon-var.woff2`, the official
variable web font from release v1.400, unmodified), so they look the same on every machine whether
or not the font is installed. `--font-mono` in `public/styles/tokens.css` is the one place the stack
is named: the bundled face first, then the system's (`ui-monospace`, DejaVu Sans Mono, `monospace`),
which is what shows if the file cannot load. The face is loaded before the first pane exists
(`public/core/fonts.js`), because xterm measures its cell from whatever font it finds when a pane
opens. Boot waits for it for at most 3 seconds; if it lands later (a phone on a slow link: the file
is about 500 KB, and it is not cached, because the URL carries the session token), the terminals
already open measure again.

Monaspace is licensed under the SIL Open Font License 1.1 (`public/fonts/LICENSE-Monaspace.txt`
ships with the font). The license reserves the name "Monaspace", so the file must stay unmodified:
no subsetting or editing it. To change families (Argon, Xenon, Radon and Krypton share its metrics
and axes), replace the file and the `font-family` name in `public/styles/fonts.css`.

**Your own font and terminal size.** Set them in `config.json`, or in the launcher editor's
**General** item (**Font**, **Terminal text size**):

```json
"appearance": { "fontFamily": "JetBrains Mono", "fontSize": 16 }
```

- **fontFamily** is an installed font's name. It takes Monaspace Neon's place everywhere the app
  uses it (its monospace text and every terminal), with Monaspace Neon and the system stack behind
  it, so a font that is not installed falls back cleanly. Choose a monospaced font, or terminals
  will not line up.
- **fontSize** is the terminal text size in pixels, from 10 to 28; the default is 15.

Saving applies both at once, open terminals included. A value the cockpit cannot use (a name with
quotes or semicolons, a size out of range) is explained on its field and not saved.

Not covered: Monaspace's ligatures and "texture healing" come from the `calt` feature, which xterm
does not apply across cells, so they show in the page's own text (the tree, the "Will run:" line)
but not in the terminal. The font has no braille glyphs; those come from the fallback stack.

## Theme

The cockpit is light or dark. Set `appearance.theme` in `config.json`, or **Theme** in the launcher
editor's **General** item:

```json
"appearance": { "theme": "dark" }
```

- **"system"** (the default) follows the operating system's light/dark setting.
- **"light"** or **"dark"** overrides it everywhere at once: the interface, terminals, the Squad
  board, file previews and, in the desktop app, the window itself. Saving applies it with no reload.

On Linux, Electron sees the system preference only through the xdg-desktop-portal (or GTK). On a
desktop without one (XFCE or i3, say) it reports light even when the desktop is dark, so with
**"system"** the desktop app also asks `gsettings` (`org.gnome.desktop.interface` `color-scheme`, else a
GTK theme whose name contains "dark"). If that is not available either, choose **"dark"** here.

## Keeping the computer awake

The desktop app can hold off sleep. Set `power.keepAwake` in `config.json`, or **Keep awake** in the
launcher editor's **General** item:

```json
"power": { "keepAwake": "while-working" }
```

- **"off"** (the default) leaves your power settings alone.
- **"while-working"** keeps the display and the computer awake while at least one agent session is
  working (a session `claude agents` reports as working or busy), and lets go as soon as none is.
  A poll that fails holds nothing until the next good one.
- **"always"** keeps them awake for as long as the window is open.

Saving applies it with no reload. The hold is one Electron power-save blocker
(`prevent-display-sleep`); a reload, a renderer crash or closing the window releases it. The browser
version never holds anything: only the desktop shell can.

## The desktop window

An Electron window that runs its own loopback server on a **stable port** (24821; `COCKPIT_DESKTOP_PORT` overrides it, `COCKPIT_DESKTOP_PORT=0` picks any free port for a fresh origin as tests do, and a taken port falls back to any free one). The port matters: browser storage is keyed by origin, so a random port per launch would lose the saved pane layout on every restart. Same code on Linux and macOS. The window can only show its own origin; external
links open in the system browser. It needs `claude` and `python3` on `PATH`, so
launch it from a shell until a launcher/`.desktop` entry sets `PATH` for you.
To open the cockpit from a phone, see [LAN access](#lan-access).

Gotcha: Electron holds `ready` until an ESM entry finishes evaluating, so
`main.mjs` must not top-level-await `app.whenReady()` (it hangs silently).

### Live diagnosis (`COCKPIT_REMOTE_DEBUG_PORT`)

Launch with `COCKPIT_REMOTE_DEBUG_PORT=9222 pnpm desktop` to open the window's Chrome
DevTools Protocol on `127.0.0.1:9222`. A Claude session (or `chrome://inspect`) can then
read live metrics from the real window (CPU time, DOM node count, style recalcs) and take
traces without you recording one by hand. Each terminal pane's `.phost` carries
`data-renderer` (`webgl`, `dom`, or `dom-context-lost`): a pane on the DOM renderer keeps
its whole screen as DOM nodes. Off by default and only for diagnosis: anything on this
machine that can reach the port can drive the window and its terminals.

### Keyboard shortcuts

Shortcuts work while a terminal has focus: a registered shortcut always wins over
the terminal, and every other key reaches it. **Help → Keyboard Shortcuts** lists
the keys in effect. The menus show the keys the app started with beside each action; on
macOS only for the shortcuts the desktop process runs (see `keybindings` below). The
defaults come from the registry in `public/lib/shortcuts.js`, the only place one is
defined; `keybindings` in config.json changes them. Default Linux/Windows keys (macOS
uses Cmd for most; it is unverified):
- `Ctrl+Tab` / `Ctrl+Shift+Tab` (or `Ctrl+PageDown` / `Ctrl+PageUp`): next / previous tab, in tab-strip order, wrapping
- `Ctrl+1`…`8`: jump to that tab; `Ctrl+9`: last tab
- `Ctrl+Shift+T` / `Ctrl+Shift+W`: new tab / close tab (ends its terminals, and asks first if something is running)
- `Shift+Enter`: new line in a terminal program that supports one (same as `Alt+Enter`)
- `F2` on a focused tab, a double-click, or its right-click menu: rename the tab
- `Ctrl+Q`: quit; `Ctrl+Alt+R`: restart the cockpit (tmux sessions survive both)
- `Ctrl+=` / `Ctrl+-` / `Ctrl+0`: zoom in / out / reset
- `Ctrl+Shift+C` / `Ctrl+Shift+V`: copy / paste in the terminal

`Ctrl+C`, `Ctrl+Z`, `Ctrl+R`, `Esc`, `Tab`, arrows and the other terminal keys are never
bound. Quit, restart, zoom, reload and developer tools are handled in the Electron
main process, so they work even if the page hangs.

Mouse in a terminal (the hidden tmux holds the mouse so the wheel scrolls its history):
- drag, double-click (word) or triple-click (line) in a shell: copied to the clipboard on
  release; the highlight clears then, as in tmux
- `Shift`-drag (`Option`-drag on macOS): a selection that stays until `Ctrl+Shift+C` (`Cmd+C`)
- `Ctrl`-click (`Cmd`-click) a URL: opens it in your browser
- a program that takes the mouse (claude, vim, less) does its own selection and copy
- typing while a shell is scrolled up returns it to the live bottom, and the key reaches the shell

## LAN access

The desktop app can also serve the cockpit to your network. It is off until you turn it on.
1. Open the launcher editor (the gear beside **Workspace**), choose **General**, set **LAN access** to On and choose
   a **Network interface**. Save is refused until you choose one.
2. Open **Servers**. It shows the address, with **Copy URL** and **Turn off**. Open the copied URL on the
   other device.

What you are allowing:
- Anyone with the LAN URL who can type into Claude can run commands on this computer as you. Attaching to your Claude
  sessions is on whenever LAN access is.
- Traffic is plain HTTP and the token is in the URL, so anyone who can watch the network can take it.
- Even without `COCKPIT_ALLOW_LAN_LAUNCH=1` a viewer can read your agents, the cw feed, the launcher list, the
  workspace tree, the server list and board art.
- With `COCKPIT_ALLOW_LAN_LAUNCH=1` in the desktop app's environment a viewer can also open terminals, start
  servers, read previews and notes, and edit the settings. The LAN settings themselves can only be changed from
  the desktop app, but a shell can edit the config file, which applies at the next start.

How it behaves:
- LAN access stays on across restarts and on any network that gives this interface the same address; turn it off before joining a network you do not trust.
- The URL has a token of its own, which is only kept in memory. It changes each time LAN access is turned on or
  Cockpit restarts, so copy it again.
- Turning it off, in **Servers** or in the settings, closes the server and drops everyone connected. If the change
  cannot be saved, Servers says so: it is off for now and comes back at the next start.
- If the interface loses that address, the server stops within seconds and Servers says why. It does not start
  again by itself: save a change to the LAN settings, or restart Cockpit.
- Editing the file does not stop a running LAN server; use Turn off.
- It uses port 24822, or any free port when that one is taken. IPv4 only.

The setting in `config.json`:

```json
"lan": { "enabled": true, "interface": { "name": "wlan0", "address": "192.168.1.20" } }
```

A server you start by hand ignores this setting: `COCKPIT_HOST=<lan-ip> node server.mjs` serves that address
until you stop it. On an address other than loopback it now needs `COCKPIT_ALLOW_LAN_LAUNCH=1` to attach to Claude,
as it already did for terminals.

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
Launcher arguments and `env` values may use `{{name}}` placeholders (for example,
`["cw", "orchestrator-start", "--client", "{{client}}"]`). Cockpit asks for
each name once, even when shared with `"env": { "CW_CLIENT": "{{client}}" }`.
Values are passed literally without shell expansion. A `{{client}}` field suggests every name from the
existing cw status feed, including idle clients omitted from the status rail;
the field remains editable if the feed is stale or unavailable. Esc or Cancel
leaves the session unstarted.

Launched sessions are real interactive terminals (so Monitor and orchestrators
work), held by a **private tmux server** (`tmux -L cw-cockpit`, config in
`tmux.conf`). You never see tmux: no status bar, no prefix key. Sessions survive
closing a pane, restarting the app or server, and phone disconnects. Open tabs,
their names and splits are saved in window storage and restored on startup; closing
a tab ends its terminals, after a warning if something is still running. Terminal counts beside workspace directories include their
subdirectories, even when collapsed. Open a directory's **⋯** menu (or
right-click / long-press) to **Show** an open terminal, **Reattach** a detached
terminal, or view retained output from an exited command. Server terminals are
excluded from these counts and menus. The launchers below **Start new session**
create fresh sessions. Tabs sit in collapsible workspace groups in the tab
strip. Click a path label to collapse or expand its tabs; long labels are
shortened, with the full path available on hover and to assistive technology.
Group disclosure state survives reload. A split tab belongs to its first pane's
directory; collapsing its group leaves the active terminal on screen. Server terminals
stay in the separate **Servers** panel. Your own tmux server is never touched.
Needs `tmux` installed.

A reboot ends the tmux server, and every terminal with it. While terminals run, the cockpit server
keeps a record of each one: its directory, its launcher, and the Claude Code conversation running in
it, taken from the file Claude Code keeps in `~/.claude/sessions/` while it runs (read only for the
cockpit's own terminals). The record is `$XDG_STATE_HOME/cw-cockpit/sessions.json`
(`~/.local/state/cw-cockpit/sessions.json` by default, 0600). Every change to it is
read-modify-write under a lock file, so the desktop app and a LAN server can share it. A record unseen
for a month while a cockpit ran is dropped. A file that cannot be parsed is moved aside, never
overwritten.

After a reboot the saved tabs come back with a banner on each such pane. Pressing it starts the
terminal again under the same name:
- A Claude terminal resumes its conversation with `claude --resume <id>`, in the worktree it ran in,
  without the launcher's `-w`. So does a plain terminal where Claude was started by hand.
- Any other terminal starts its launcher again.
- Launchers that ask for values at start are started from the directory menu instead.

A terminal killed from the cockpit is forgotten. One whose shell you exit closes its pane, so nothing
offers it again, and its record ages out. Records are never dropped just because a terminal is
missing: a tmux that died looks the same.
A shutdown that stops tmux while the app is open leaves the panes in place with the same banner. Only
terminals that ran under a cockpit with this feature can be resumed. `COCKPIT_SESSION_RECORDS` and
`COCKPIT_CLAUDE_SESSIONS` redirect the two paths. A cockpit on any tmux socket but the default one
(every test) keeps no records unless they are set.

Cockpit shows cw queues and attachable Claude background sessions. Claude's
busy state is labeled **reported busy**: the feed does not verify model progress
or usage limits. A running terminal process uses a neutral dot.

Security: the browser sends `{path, launcher}` and, for templated launchers,
the prompted values; the command still comes from config. Values are bounded
text substituted in argv and are never interpreted as shell syntax. `path` is
realpath-resolved and must stay inside `root` (no `..`, no
symlink escape). Terminals are shell access, so launching and attaching are
refused on a non-loopback address unless `COCKPIT_ALLOW_LAN_LAUNCH=1`. Attaching to Claude is refused
there too, except on the desktop app's own [LAN access](#lan-access), which you turn on yourself.

### Editing presets in the app

Server commands have their own configuration, `~/.config/cw-cockpit/servers.json`
(`COCKPIT_SERVER_CONFIG` overrides the path), and their own **Edit server commands**
editor in the collapsible **Servers** panel. **Start server** offers only those commands;
it never falls back to agent launchers or a login shell. The initial list is empty.
A server command is never started twice: choosing one that is already running (the picker marks
it "running: show it") shows the running session, because servers such as `cw dev-queue serve`
hold a lock and a second copy would die at once. Every running server gets its view back when the
app restarts, even one whose view was closed.
See `servers.example.json` and `server-config.schema.json` for the JSON Schema.
Each entry has an `id`, an argv `command`, optional `label` and `env`, and an optional
`path` relative to its own workspace `root`. Paths must exist within that root,
including after resolving symlinks. A program name without a slash is looked up on
`PATH`; a program path with a slash is resolved from that entry's project directory.
Use entries such as:

```json
{
  "root": "~/workspace",
  "servers": [{ "id": "dev", "label": "Development", "path": "my-project", "command": ["pnpm", "dev"] }]
}
```

The editor validates while typing and uses the same atomic saves and private backups
as the launcher editor. Invalid server configuration disables server launching rather
than substituting defaults. These presets are an organizational boundary: commands
you explicitly configure can execute arbitrary programs, so configure only server and
auxiliary commands here. Running server sessions carry a separate purpose marker so
agent terminals are never restored into the drawer.

The gear in the sidebar header (or "Edit launchers..." at the bottom of the launch menu)
opens the configuration editor: a list of launchers (or server commands) on the left and a short
form for the selected one on the right. Add (blank or from a preset), duplicate, remove and reorder
entries, enter a program and paste its space-separated arguments (quote values with spaces), choose
the default launcher, and edit environment variables (under Advanced) without hand-editing JSON; a
live "Will run:" line shows the exact command. It
validates as you make changes (the server's validation, shown next to the field), closing with unsaved changes asks first, and
**Save is blocked while anything is wrong**, which is stricter than the runtime on purpose: the
runtime ignores unknown keys, so a typo like `"lauchers"` would otherwise silently drop every
preset. Save is atomic and writes
mode 0600 (env values can be sensitive). It keeps `config.json.bak` (the previous version) and
`config.json.orig` (the first version it ever overwrote, never touched again, so a hand-written
config survives any number of edits), both 0600. Save writes the whole file as the editor loaded it, so
close the editor before you edit `config.json` by hand: a change made while it is open is overwritten. A config that is a symlink (say, into a
dotfiles repo) is written through to the real file instead of being replaced by a copy.
**The backups then sit beside the real file**, and env values (profile names, possibly keys) are
in them: if that directory is a git repo, ignore `config.json.bak` and `config.json.orig` there. The
menu picks the change up immediately.

A `command` is an argv array: the program and each argument are passed directly, without shell
expansion. After a configured terminal command exits, the same terminal opens a login shell so it
stays available until you exit that shell. Closing the tab ends the session. `command: null`
starts directly in the login shell. Arguments that contain a NUL, or are exactly `;` or end with `;`
(tmux reads that as the end of the command and would parse what follows as a tmux command), are
rejected, as is a program name containing `=`. The editor surfaces these validation errors before
the config is saved. Starter examples are
available for Claude worktrees, Claude via Bedrock, and a development server.

Worktrees: Claude has a flag, so `{"id": "claude-worktree", "label": "Claude (worktree)",
"command": ["claude", "--worktree"]}` is a preset like any other (it needs a git repo; each
launch makes a new worktree). Codex and OpenCode have their own worktree options: put them in
`command`.

Bedrock: give a preset an `env`, which also keeps work and personal launches separate:

    { "id": "claude-bedrock", "label": "Claude (Bedrock)", "command": ["claude"],
      "env": { "CLAUDE_CODE_USE_BEDROCK": "1", "AWS_REGION": "us-east-1", "AWS_PROFILE": "work" } }

See the [Claude Code Bedrock docs](https://code.claude.com/docs/en/amazon-bedrock) for the
variables (including model pinning). `aws sso login` is still on you. Editing this file is code
execution (it defines what the launcher runs), so it is refused on a LAN bind just like
launching.

### Settings and environment variables

Every setting of the launcher config except the launchers themselves is described once, in
`config.schema.json`, and the editor's **General** item is drawn from that schema: a field per
setting, with the schema's title as its label, its description as the hint, and its type, range and
default. Add a setting to the schema and it appears in the editor; there is no second list to keep in
step. Settings the schema marks `x-advanced` sit in a collapsed **Advanced** group at the end.
- `root` (default `~/workspace`), `notesDir` (`notes/scratch`): no environment override.
- `artServerUrl` (no downloads): `COCKPIT_ART_URL`, even when empty or invalid.
- `appearance.theme` (`system`), `appearance.fontFamily` (the bundled font), `appearance.fontSize` (15): none.
- `power.keepAwake` (`off`): none.
- `lan.enabled` (off), `lan.interface` (none): none. See [LAN access](#lan-access).
- `keybindings` (the default keys): none. Maps a shortcut id to `{"linux": "...", "mac": "..."}` (either may be
  left out) or to `null` for no key, for example `{"new-note": {"linux": "Control+Alt+K"}}`. The ids are listed
  in `config.schema.json` and in the editor's **Keyboard shortcuts** section, where you change a shortcut by
  choosing its keys and pressing the new combination (for the platform you are on). Save
  refuses a key that a terminal needs or that another shortcut has, and a hand-edited mistake gives a warning
  and counts as the default. A hand edit applies when you open the launcher editor (no save needed),
  and every save in the editor applies the file too; **Help > Keyboard Shortcuts** then shows the new keys
  (tested on Linux only). The shortcuts the desktop process runs itself (quit, restart, reload, zoom, full
  screen, developer tools and the edit commands except Copy) apply after a restart. If you give one of their
  keys to another shortcut, that shortcut has no key until then. The native menus show the keys from the last
  start; on macOS, where a menu key is always active, they show none for shortcuts that change without a restart.
- `cwFeedIntervalSeconds` (Advanced; 20, from 5 to 3600): `COCKPIT_CW_INTERVAL_S`.
- `cwTickSeconds` (Advanced; 30, from 1 to 3600): `COCKPIT_CW_TICK_S`.

The two cw timings are read when Cockpit starts. For every setting with an environment override the
precedence is the same: a usable environment value, else a valid saved value, else the default.
(A number from the environment is clamped into the schema's range; one that is not a number is ignored.)
While a variable is overriding a setting, the editor marks its field with a **$** button: hover it,
or reach it with Tab, to see which variable it is, its value, and that it wins over the value saved
in the field. Escape hides the detail.

Some variables are deliberately not settings: they locate the config itself or are needed before it
is read (`COCKPIT_CONFIG`, `COCKPIT_SERVER_CONFIG`, `COCKPIT_HOST`, `COCKPIT_DESKTOP_PORT`,
`COCKPIT_TMUX_SOCKET`, `COCKPIT_USER_DATA`), are secrets or security decisions that must not live in a
file (`COCKPIT_TOKEN`, `COCKPIT_ALLOW_LAN_LAUNCH`, `COCKPIT_REMOTE_DEBUG_PORT`), or exist for tests and
release checks (`COCKPIT_SESSION_RECORDS`, `COCKPIT_CLAUDE_SESSIONS`, `COCKPIT_SMOKE`,
`COCKPIT_SMOKE_JS`, `COCKPIT_SHOT`, `CW_COCKPIT_NO_AUTO_INSTALL`). `test/config-schema.test.mjs` fails
when the server's source reads a `COCKPIT_*` name that is neither a schema setting's `x-env` nor on
that list with its reason, and when a schema property is neither drawn by the generic form nor declared
as hand-written, so a setting cannot exist without being in the editor.

### Panes and tabs

A tab is a layout of panes. Each pane has a header with **split right**, **split down** and
**close**. One click on a split button opens a plain Terminal in the same directory; shift-click,
right-click or a long-press opens the launcher menu to choose something else. **+** at the end
of the tab bar adds a tab (launcher menu for the focused pane's directory). Dragging a divider
resizes; closing a pane only detaches it (the session keeps running in tmux, and is ended from
the rail's `x`). Opening a session that is already on screen focuses its pane. Panes and tabs move without
restarting their sessions: each pane header has a **⋯** (pane actions) menu to move the pane to a
new tab or into another tab, or swap it with a neighbour; dragging a pane by its header (mouse or
pen) does the same, with Esc to cancel; and a tab can be reordered inside its workspace group from
its context menu (right-click, the Menu key or Shift+F10) or by dragging it. The arrangement
survives a reload and an app restart (the window uses a stable port for exactly this); panes
whose sessions no longer exist are dropped. If a saved pane cannot be restored because its
_source_ is unavailable (say `claude` is not installed but a saved pane was a Claude session),
restore waits up to 15s for the source, restores what it can, and then **does not save layout
changes for that session**, so the stored layout is never overwritten with a reduced one.

### Scratch notes

`+` > New scratch note (or Ctrl+Shift+N) opens a plain markdown editor in its own tab, for text
you want to paste around. It saves as you type to a `.md` file and has a "Copy all" button.
Notes go in `notes/scratch` under the workspace root; set `notesDir` in the config (or
"Scratch notes folder" in the config editor's General page) to put them elsewhere on this
machine. Anything that can read your files, agents included, can read them.

### Preview

Choose **File → Open File…** or **+ → Open file…**, or press **Ctrl+Alt+O** (**Cmd+O** on macOS).
Paste an absolute or workspace-relative path and press Enter to preview it in a tab.
Ctrl+O stays available to terminal programs. Use **Source** in the pane header to read the
original Markdown or HTML and **Rendered** to switch back. Both views are read-only.

Ctrl-click (Cmd-click on macOS) a printed path to a `.md`, `.markdown`, `.html` or `.htm` file and
it opens in a read-only preview pane beside the terminal. The pane re-reads the file as it changes,
keeps your scroll position, and moves, splits and closes like any other pane. Scripts in a previewed
file never run, and the pane sends nothing to any session. Only files under the workspace root can be
previewed.

## Quality gate

One script is the merge gate, and CI runs the same one:

    scripts/ci-local.sh

It first checks that node, pnpm, uv and **tmux** are present (the launcher
integration test skips itself without tmux, and a gate that silently skips a test
is not a gate), then installs from the lockfiles so a local run cannot pass
against stale dependencies. After that, in order, failing fast and naming the
step: no suppression comments (`@ts-ignore`, `@ts-expect-error`, `biome-ignore`,
`# noqa`, `# ruff: noqa`, `# type: ignore`, `# fmt: off`, ...; the scanner fails
closed), `uv lock --check`, Biome (lint + format + imports, warnings are errors),
`tsc` over all JS (baseline), `tsc --strict` over every root `*.mjs` module
(`tsconfig.strict.json`), `ruff check` (including `ARG`), `ruff format --check`,
`mypy --strict` for `pty_bridge.py`, and the tests. The gate scripts have their
own tests (`test/gate-scripts.test.mjs`).

**Pinning and the two-week rule.** Tool versions are exact-pinned and were at
least two weeks old when added. New ones are held to it: `uv` by `exclude-newer`
in `pyproject.toml`, JS packages by `minimumReleaseAge` in `pnpm-workspace.yaml`,
and GitHub Actions by Dependabot's 14-day cooldown (`.github/dependabot.yml`).
pnpm re-checks _every_ lockfile entry (transitive ones too) on every install,
including CI's frozen install, so a freshly bumped lockfile fails the install step
until each entry in it is 14 days old. That is the rule working, not flakiness:
wait, or pin the previous release.
Actions are pinned to commit SHAs; `uv` and Node are pinned in the workflow
(`.node-version`).

**End-to-end suite (part of the gate):** `pnpm test:e2e` drives the real Electron
shell with `playwright-core` on a private Xvfb display with a window manager
(`icewm`, else `openbox`; it needs both installed and never uses your own display),
with a temp workspace, temp launcher config, its own tmux server and its own
Electron storage (`COCKPIT_USER_DATA`), so it cannot touch your sessions, config
or saved layout. `claude` and `cw` are replaced by failing stubs, so your real
sessions never appear. It checks boot, the config editor and launching a terminal,
runs an `axe-core` scan (serious/critical WCAG 2.x A/AA violations fail), and writes
screenshots to `test-results/` (git-ignored) for review. Violations that already
existed are recorded in `test/e2e/axe-allowlist.json`, which may only shrink
(compared with the merge base by `scripts/check-ratchets.mjs`).

Files run in parallel, as many as the CPUs allow (`COCKPIT_E2E_CONCURRENCY=1`: one by one). The run ends
with each file's wall time and app launches, the ten slowest files and the total. The gate warns, and does
not fail, when a run at the concurrency recorded in `scripts/e2e-budget.json` is over that budget (a total
plus a tolerance; both may only shrink). See "The gates" in [ARCHITECTURE.md](ARCHITECTURE.md).

Run it alone with `pnpm test:e2e` (after `pnpm install`; the Electron binary comes from
`node node_modules/electron/install.js`, which the gate runs for you). Each test saves
screenshots to `test-results/<test-file>/<name>.png`; open the ones a change touched.

**Changing the interface:** read [ARCHITECTURE.md](ARCHITECTURE.md) (module map, where new
code goes, what each gate protects), [UX-CONVENTIONS.md](UX-CONVENTIONS.md) and
[DESIGN.md](DESIGN.md), and follow the change loop in
[.claude/skills/ui-change/SKILL.md](.claude/skills/ui-change/SKILL.md). The gate also enforces a
400-line file budget, raw design values only in `public/styles/tokens.css`, and the
`lib <- core <- features <- app` layering.

**Still manual:** anything the suite does not exercise, plus real `claude` / `cw`
integration and macOS. As a pre-release check, `COCKPIT_SMOKE=1 pnpm desktop` (add
`COCKPIT_SHOT=/tmp/shot.png` to save a screenshot) must print a `SMOKE` line with
`rows`, `clients`, `tree` and `cw=[cw: ok ...]`.

The browser modules (`public/app.js`, `public/lib|core|features/`) and the tests are only checked in
non-strict mode for now; tightening them is tracked in #4.

## Security

The server can type into your agents and open shells. It binds 127.0.0.1, requires a random
per-run token on every request, rejects WebSocket upgrades whose Origin is not
itself, and only answers requests addressed to it by its own Host. [LAN access](#lan-access) adds a second listener
on one chosen address, with its own token, Host and Origin; the desktop window's token never works there. It only spawns for ids matching `^[0-9a-f]{8}$`. A preview reads only files under the
workspace root, renders them on the server with script stripped, and is refused on a LAN bind unless
`COCKPIT_ALLOW_LAN_LAUNCH=1`.

## cw enrichment

`/api/cw` (token-gated) serves a joined view of the cw queue: per-client
attention (BLOCKED > NEEDS_YOU > FINE, an unknown `skip_reason` reads BLOCKED),
and per-ticket stage, lane, attempts, PR state and peek verdict. Sources, all
read-only: `cw dev-queue tasks|status --json`, `cw queue peek --json`,
`cw session list --json` (the bridge: cw session id -> `surface_ref`, which is
the id `claude agents` / `claude attach` use). Never poll `cw list` / `cw status`:
they run a full `reconcile()`.

Demand-driven: nothing runs unless a viewer asks, and N viewers share one
process per source per interval (`cwFeedIntervalSeconds` in the config, or `COCKPIT_CW_INTERVAL_S`;
default 20, min 5).
Failed refreshes keep the last good data and mark the source; both ticket
sources down is an outage, never an empty board.

The board's waiting rules use the cw tick (`cwTickSeconds` in the config, or `COCKPIT_CW_TICK_S`;
seconds, default 30) independently. Changing the shared HTTP polling interval does not
change this ticket clock. Both are Advanced settings in the editor; see "Settings and environment variables".

    pnpm test                 # unit tests on captured, redacted cw fixtures
    COCKPIT_LIVE=1 pnpm test  # also parse this machine's real cw output
    COCKPIT_SMOKE=1 COCKPIT_SHOT=/tmp/shot.png pnpm desktop   # window + screenshot

## Not done yet

- Message box via `cw session send`.

### Board replay consumer

Board consumers may pass `COCKPIT_CW_TICK_S` (the cw scheduler tick, default 30 seconds)
as numeric `tickSeconds`; production transit uses at least 150 seconds and otherwise
one second longer than the configured tick. `COCKPIT_CW_INTERVAL_S` controls feed
polling (default 20 seconds). The deterministic A3 replay uses its isolated
three-second transit constructor and is run with:

    node test/replay/board-moments.mjs
    node test/replay/board-moments.mjs --reverse-rows

Each command writes one compact JSON array and a final LF. It contains 63 frames;
`sequence` is the committed roster sequence, repeated for the nine samples in each
poll. Live frames expose read-only poses via `frame.poses.get(keyOf(ticketId, client))`
and `frame.poses.values()`, plus ordered `frame.interactions`.

## License

cw-cockpit is released under the [Unlicense](LICENSE). Bundled third-party assets keep their own
licences:
- Monaspace Neon (`public/fonts/monaspace-neon-var.woff2`) is under the SIL Open Font License 1.1,
  whose text ships in `public/fonts/LICENSE-Monaspace.txt`.
- The app icon (`assets/icon.svg`, `assets/icon.png`, `assets/icon.icns`) is built from glyph
  outlines of DejaVu Sans Mono, from the [DejaVu fonts](https://dejavu-fonts.github.io/License.html).
