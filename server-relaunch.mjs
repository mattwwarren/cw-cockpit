/** @typedef {{ id: string, label: string, command: string[] | null, env?: Record<string, string> }} ServerLauncher */
/** @typedef {{ name: string, purpose: string, launcher: string, exited: boolean }} TmuxSession */
/** @typedef {new (message: string, status?: number) => Error} RequestErrorConstructor */

/**
 * @param {() => Promise<TmuxSession[]>} list
 * @param {(args: string[]) => Promise<{ stdout: string, stderr: string }>} tmux
 * @param {RegExp} sessionPattern
 * @param {string} serverPurpose
 * @param {RequestErrorConstructor} RequestError
 */
export function createServerRelauncher(list, tmux, sessionPattern, serverPurpose, RequestError) {
  /** @param {{ name: string, cwd: string, launcher: ServerLauncher }} target */
  return async function relaunchServer({ name, cwd, launcher }) {
    if (!sessionPattern.test(name)) throw new RequestError("bad session name");
    if (!launcher.command?.length) throw new RequestError("server command must include a program");
    const session = (await list()).find((item) => item.name === name);
    if (!session) throw new RequestError("no such session", 404);
    if (session.purpose !== serverPurpose) throw new RequestError("not a server session");
    if (session.launcher !== launcher.id) throw new RequestError("server command changed; reload the server view", 409);
    if (!session.exited) throw new RequestError("server is still running", 409);

    const args = ["respawn-pane", "-k", "-c", cwd];
    for (const [key, value] of Object.entries(launcher.env ?? {})) args.push("-e", `${key}=${value}`);
    args.push("-t", `=${name}:`, "--", "/usr/bin/env", "--", ...launcher.command);
    await tmux(args);
  };
}
