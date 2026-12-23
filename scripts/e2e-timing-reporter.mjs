// node:test reporter for `pnpm test:e2e`: the built-in spec output, then what each file cost. It also
// writes test-results/e2e-timing.json for check-e2e-budget.mjs. It only reports: the runner owns the
// exit code, and the gate step owns the verdict on the budget.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, type } from "node:os";
import { dirname, join } from "node:path";
import { compose, Readable } from "node:stream";
import { spec } from "node:test/reporters";
import { fileURLToPath } from "node:url";
import { concurrencyFrom } from "./lib/e2e-concurrency.mjs";
import { createTiming, formatReport, TIMING_FILE } from "./lib/e2e-timing.mjs";

const OUTPUT = join(dirname(fileURLToPath(import.meta.url)), "..", TIMING_FILE);

/** The machine and how many files ran at once, without anything that names the machine or its user. */
function measuredOn() {
  const cores = cpus();
  const concurrency = concurrencyFrom(process.execArgv);
  return {
    os: `${type()} ${release()}`,
    cpu: cores[0].model,
    cores: cores.length,
    node: process.version,
    date: new Date().toISOString().slice(0, 10),
    ...(concurrency === null ? {} : { concurrency }),
  };
}

export default async function* e2eTimingReporter(source) {
  rmSync(OUTPUT, { force: true }); // a run that dies must not leave an older run's timing to be judged
  const timing = createTiming(process.cwd());
  async function* visible() {
    for await (const event of source) if (!timing.take(event)) yield event;
  }
  yield* compose(Readable.from(visible()), new spec());

  const result = timing.result();
  mkdirSync(dirname(OUTPUT), { recursive: true });
  writeFileSync(OUTPUT, `${JSON.stringify({ ...result, measured_on: measuredOn() }, null, 2)}\n`);
  yield `\n${formatReport(result)}\n`;
}
