"""PTY bridge: run a fixed attach command on a pseudo-terminal, stdio <-> pty.

Why Python and not node-pty: node-pty needs a native build (make + toolchain)
and this spike should run with zero native deps. stdlib `pty` is enough.

Protocol (parent is server.mjs):
  stdin   bytes typed by the user -> written to the pty master
  stdout  bytes read from the pty master -> terminal output
  fd 3    control lines, e.g. "R <rows> <cols>\n" -> TIOCSWINSZ + SIGWINCH

Usage: python3 -I pty_bridge.py claude <8-hex-session-id> [rows cols]
       python3 -I pty_bridge.py tmux   <cockpit-session-name> [rows cols]

The bridge builds the argv itself from one of two fixed modes, so a caller can
never make it run an arbitrary command: only a validated id or session name
varies. The tmux mode talks to the private cw-cockpit tmux server (socket name
from COCKPIT_TMUX_SOCKET) using this repo's tmux.conf.
"""

from __future__ import annotations

import fcntl
import os
import pty
import re
import select
import signal
import struct
import sys
import termios

CONTROL_FD = 3
SESSION_ID = re.compile(r"^[0-9a-f]{8}$")
TMUX_SESSION = re.compile(r"^cockpit-[a-z0-9-]{1,40}$")
TMUX_SOCKET = re.compile(r"^[a-z0-9-]{1,40}$")
TMUX_CONF = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tmux.conf")


def build_argv(mode: str, target: str) -> list[str] | None:
    """The one place a command line is made. None means the request is refused."""
    if mode == "claude" and SESSION_ID.match(target):
        return ["claude", "attach", target]
    if mode == "tmux" and TMUX_SESSION.match(target):
        socket = os.environ.get("COCKPIT_TMUX_SOCKET", "cw-cockpit")
        if not TMUX_SOCKET.match(socket):
            return None
        # `=` makes the match exact, so a name can never prefix-match another session.
        # -u forces UTF-8: without a UTF-8 locale tmux draws every non-ASCII glyph as "_".
        return ["tmux", "-u", "-L", socket, "-f", TMUX_CONF, "attach-session", "-t", "=" + target]
    return None


def set_size(fd: int, rows: int, cols: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main() -> int:
    argv = build_argv(sys.argv[1], sys.argv[2]) if len(sys.argv) >= 3 else None
    if argv is None:
        print(
            "usage: pty_bridge.py claude <8-hex-id> | tmux <cockpit-name> [rows cols]",
            file=sys.stderr,
        )
        return 2
    rows = int(sys.argv[3]) if len(sys.argv) > 4 else 30
    cols = int(sys.argv[4]) if len(sys.argv) > 4 else 100

    # Looked for before the fork: with no control channel, the pty master would take number 3.
    try:
        os.fstat(CONTROL_FD)
        has_control = True
    except OSError:
        has_control = False

    pid, master = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        if argv[0] == "tmux":
            # Started from inside a tmux pane, a client refuses to attach ("sessions should be
            # nested with care") whenever its tty matches one of the server's pane ttys, which a
            # recycled pty name is enough to cause. Panes get their own TMUX from the server.
            os.environ.pop("TMUX", None)
            os.environ.pop("TMUX_PANE", None)
        os.execvp(argv[0], argv)
    set_size(master, rows, cols)

    def shutdown(_signum: int, _frame: object) -> None:
        try:
            os.kill(pid, signal.SIGHUP)
        finally:
            os._exit(0)

    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGHUP, shutdown)

    control_buf = b""
    stdin_fd = sys.stdin.fileno()
    stdout_fd = sys.stdout.fileno()
    watch = [master, stdin_fd]
    if has_control:
        watch.append(CONTROL_FD)

    while True:
        readable, _, _ = select.select(watch, [], [])
        if master in readable:
            try:
                data = os.read(master, 65536)
            except OSError:
                break
            if not data:
                break
            os.write(stdout_fd, data)
        if stdin_fd in readable:
            data = os.read(stdin_fd, 65536)
            if not data:
                # The parent is gone (app quit, restart or crash) and sent no signal. The client
                # would stay attached for good, and waitpid below with it: hang it up.
                os.close(master)
                os.kill(pid, signal.SIGHUP)
                break
            os.write(master, data)
        if has_control and CONTROL_FD in readable:
            chunk = os.read(CONTROL_FD, 4096)
            if not chunk:
                watch.remove(CONTROL_FD)
                continue
            control_buf += chunk
            while b"\n" in control_buf:
                line, control_buf = control_buf.split(b"\n", 1)
                parts = line.split()
                if len(parts) == 3 and parts[0] == b"R":
                    try:
                        set_size(master, int(parts[1]), int(parts[2]))
                        os.kill(pid, signal.SIGWINCH)
                    except (ValueError, OSError):
                        pass

    _, status = os.waitpid(pid, 0)
    return os.waitstatus_to_exitcode(status)


if __name__ == "__main__":
    sys.exit(main())
