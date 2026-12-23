// The e2e time budget (scripts/e2e-budget.json): one entry per kind of machine, each a measured
// total plus a tolerance. Pure logic; check-e2e-budget.mjs and check-ratchets.mjs use it.
//
// A total is judged only against an entry measured at the same concurrency. A machine with a different
// core count may run at another one: its total is printed and not judged, and the limit is not scaled.
import { ratchetRegressions } from "./ratchet.mjs";

/**
 * @typedef {{ total_ms: number, tolerance_pct: number }} Limits
 * @typedef {Limits & { measured_on: import("./e2e-timing.mjs").MeasuredOn }} BudgetEntry
 * @typedef {{ local: BudgetEntry, actions?: BudgetEntry }} Budget
 */

export const BUDGET_FILE = "scripts/e2e-budget.json";
export const ENTRY_NAMES = ["local", "actions"];
const ENTRY_FIELDS = ["total_ms", "tolerance_pct", "measured_on"];
const MEASURED_ON_TEXT = ["os", "cpu", "node", "date"];
const MEASURED_ON_FIELDS = [...MEASURED_ON_TEXT, "cores"];

const isRecord = (/** @type {unknown} */ value) => typeof value === "object" && value !== null && !Array.isArray(value);
const hasExactly = (/** @type {any} */ value, /** @type {string[]} */ fields) =>
  isRecord(value) && Object.keys(value).sort().join() === fields.toSorted().join();
const isPositiveInteger = (/** @type {unknown} */ value) => Number.isSafeInteger(value) && Number(value) > 0;

/**
 * @param {string} name
 * @param {any} entry
 * @returns {string | null}
 */
function entryProblem(name, entry) {
  if (!hasExactly(entry, ENTRY_FIELDS)) return `${name}: must have exactly ${ENTRY_FIELDS.join(", ")}`;
  if (!isPositiveInteger(entry.total_ms)) return `${name}.total_ms must be a positive integer`;
  if (!Number.isSafeInteger(entry.tolerance_pct) || entry.tolerance_pct < 0)
    return `${name}.tolerance_pct must be a non-negative integer`;
  // Optional, so a budget recorded before they existed (the one at the merge base) stays valid.
  const { concurrency, environment = "unrecorded", ...on } = entry.measured_on ?? {};
  if (!hasExactly(on, MEASURED_ON_FIELDS))
    return `${name}.measured_on: must have exactly ${MEASURED_ON_FIELDS.join(", ")}, and optionally concurrency, environment`;
  if (!isPositiveInteger(on.cores)) return `${name}.measured_on.cores must be a positive integer`;
  if (concurrency !== undefined && !isPositiveInteger(concurrency))
    return `${name}.measured_on.concurrency must be a positive integer`;
  const text = { ...on, environment };
  const bad = [...MEASURED_ON_TEXT, "environment"].find(
    (field) => typeof text[field] !== "string" || text[field] === "",
  );
  return bad === undefined ? null : `${name}.measured_on.${bad} must be a non-empty string`;
}

/**
 * The part of a measurement that decides how a total compares with another machine's.
 * @param {import("./e2e-timing.mjs").MeasuredOn} on
 */
export const describeMeasurement = ({ cores, concurrency, environment }) =>
  `${cores} cores, concurrency ${concurrency ?? "unrecorded"}, environment ${environment ?? "unrecorded"}`;

/**
 * Whether a run's total can be compared with an entry's. An unrecorded concurrency equals nothing.
 * @param {import("./e2e-timing.mjs").MeasuredOn} budgeted
 * @param {import("./e2e-timing.mjs").MeasuredOn} ran
 */
export const sameConcurrency = (budgeted, ran) =>
  budgeted.concurrency !== undefined && budgeted.concurrency === ran.concurrency;

/**
 * What is wrong with a parsed budget file, or null when it is valid.
 * @param {any} value
 * @returns {string | null}
 */
export function budgetProblem(value) {
  if (!isRecord(value)) return "must be a JSON object";
  const names = Object.keys(value);
  const unknown = names.find((name) => !ENTRY_NAMES.includes(name));
  if (unknown !== undefined) return `unknown entry "${unknown}" (known: ${ENTRY_NAMES.join(", ")})`;
  if (!names.includes("local")) return 'missing entry "local"';
  return names.map((name) => entryProblem(name, value[name])).find((problem) => problem !== null) ?? null;
}

/**
 * Actions uses its own entry once one is recorded; until then `local` is every machine's entry.
 * @param {Budget} budget
 * @param {Record<string, string | undefined>} env
 * @returns {"local" | "actions"}
 */
export function selectEntry(budget, env) {
  return env.GITHUB_ACTIONS === "true" && budget.actions !== undefined ? "actions" : "local";
}

/** The slowest passing total. @param {Limits} entry */
export function limitMs({ total_ms, tolerance_pct }) {
  return Math.floor((total_ms * (100 + tolerance_pct)) / 100);
}

const limits = (/** @type {Limits} */ { total_ms, tolerance_pct }) => ({ total_ms, tolerance_pct });

/**
 * Entries removed or numbers raised since the merge base. A new entry is allowed.
 * @param {Budget | null} base  null when the file is absent at the merge base (bootstrap)
 * @param {Budget} head
 * @returns {string[]}
 */
export function budgetRegressions(base, head) {
  return Object.entries(base ?? {}).flatMap(([name, recorded]) => {
    const current = head[/** @type {keyof Budget} */ (name)];
    if (current === undefined) return [`${name}: entry removed; a recorded entry may only shrink`];
    return ratchetRegressions(limits(recorded), limits(current)).map((problem) => `${name}.${problem}`);
  });
}
