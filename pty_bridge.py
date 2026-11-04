"""PTY bridge: run `claude attach <id>` on a pseudo-terminal, stdio <-> pty.

Why Python and not node-pty: node-pty needs a native build (make + toolchain)
and this spike should run with zero native deps. stdlib `pty` is enough.

Protocol (parent is server.mjs):
  stdin   bytes typed by the user -> written to the pty master
  stdout  bytes read from the pty master -> terminal output
  fd 3    control lines, e.g. "R <rows> <cols>\n" -> TIOCSWINSZ + SIGWINCH

Usage: python3 -I pty_bridge.py <8-hex-session-id> [rows cols]
"""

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


def set_size(fd: int, rows: int, cols: int) -> None:
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))


def main() -> int:
    if len(sys.argv) < 2 or not SESSION_ID.match(sys.argv[1]):
        print("usage: pty_bridge.py <8-hex-id> [rows cols]", file=sys.stderr)
        return 2
    session = sys.argv[1]
    rows = int(sys.argv[2]) if len(sys.argv) > 3 else 30
    cols = int(sys.argv[3]) if len(sys.argv) > 3 else 100

    pid, master = pty.fork()
    if pid == 0:
        os.environ["TERM"] = "xterm-256color"
        os.execvp("claude", ["claude", "attach", session])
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
    try:
        os.fstat(CONTROL_FD)
        watch.append(CONTROL_FD)
    except OSError:
        pass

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
                break
            os.write(master, data)
        if CONTROL_FD in readable:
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
