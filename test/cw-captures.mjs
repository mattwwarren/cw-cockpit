import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const FIX = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const load = (name) => JSON.parse(readFileSync(join(FIX, name), "utf8"));

/** @returns {{tasks: Record<string, unknown>[], peek: Record<string, unknown>[], status: Record<string, Record<string, unknown>>, sessions: Record<string, unknown>[]}} */
export const captured = () => ({
  tasks: load("dev_queue_tasks.json"),
  peek: load("queue_peek.json"),
  status: load("dev_queue_status.json"),
  sessions: load("session_list.json"),
});

export function fakeRun(overrides = {}) {
  const calls = [];
  const data = captured();
  const run = async (args) => {
    calls.push(args.join(" "));
    const name =
      args[0] === "queue" ? "peek" : args[0] === "session" ? "sessions" : args[1] === "tasks" ? "tasks" : "status";
    if (overrides[name]) return overrides[name](args);
    return data[name];
  };
  return { run, calls };
}

export function makeAttemptGates() {
  const queues = { tasks: [], peek: [], status: [], sessions: [] };
  const arm = (source) => {
    let resolve;
    let reject;
    const promise = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    const gate = { promise, resolve, reject };
    queues[source].push(gate);
    return gate;
  };
  const overrides = Object.fromEntries(
    Object.entries(queues).map(([source, queue]) => [
      source,
      () => {
        const gate = queue.shift();
        if (!gate) throw new Error(`no armed gate for ${source}`);
        return gate.promise;
      },
    ]),
  );
  return { arm, overrides };
}
