// The `lan` setting (config.schema.json): serving the cockpit to the network. Its rules, the words both
// the page and the server use, and what the interface picker shows. Pure and shared: the config editor's
// validator, the LAN server (lan-server.mjs) and the page read the same rules.

import { isObject } from "./values.js";

/** @typedef {{ name: string, address: string }} LanInterface */
/** @typedef {{ enabled?: boolean, interface?: LanInterface }} LanSetting */

export const LAN_INTERFACE_PATH = "lan.interface";
/** Said by the server's refusals and by the picker of a page that may not choose. */
export const LAN_MANAGE_DENIED = "LAN settings can only be changed from the desktop app or a loopback address";
const NO_INTERFACES = "No network interface with an IPv4 address was found.";
const INTERFACE_HINT = "The interface and address to serve on.";

const KEYS = ["enabled", "interface"];
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`^${OCTET}(?:\\.${OCTET}){3}$`);
const WILDCARDS = ["0.0.0.0", "255.255.255.255"];

/** @param {unknown} value @returns {value is LanInterface} */
const isInterface = (value) =>
  isObject(value) &&
  Object.keys(value).length === 2 &&
  [value.name, value.address].every((text) => typeof text === "string" && text !== "");

/** @param {unknown} value @returns {string[]} */
function interfaceProblems(value) {
  if (!isInterface(value)) return ["lan.interface: needs a name and an address"];
  // The LAN save guard compares trimmed values but writes the text as sent, so padding must not be written.
  if (value.name !== value.name.trim()) return ["lan.interface: the name must not start or end with a space"];
  if (!IPV4.test(value.address)) return ["lan.interface: use an IPv4 address"];
  return WILDCARDS.includes(value.address) ? ["lan.interface: a wildcard address is not allowed"] : [];
}

/**
 * What is wrong with a `lan` block as written, as editor problems. Whether the address is on this
 * machine is not asked here: that changes with the network, and is checked when LAN access starts.
 * @param {unknown} value  undefined: absent, which is fine
 * @returns {string[]}
 */
export function lanProblems(value) {
  if (value === undefined) return [];
  if (!isObject(value)) return ["lan: must be an object"];
  const problems = Object.keys(value)
    .filter((key) => !KEYS.includes(key))
    .map((key) => `lan: unknown key "${key}" (expected ${KEYS.join(", ")})`);
  if (value.enabled !== undefined && typeof value.enabled !== "boolean")
    problems.push("lan.enabled: must be true or false");
  if (value.interface !== undefined) problems.push(...interfaceProblems(value.interface));
  else if (value.enabled === true)
    problems.push("lan.interface: Choose a network interface before turning LAN access on.");
  return problems;
}

/** @param {LanInterface} entry */
const label = ({ name, address }) => `${name} (${address})`;

/** @typedef {{ value: string, label: string, choice: LanInterface | undefined }} PickerOption */

/**
 * What the interface picker shows. A page that may not manage LAN was not given the list, so it shows the
 * saved choice as text and never claims that the interface is missing.
 * @param {{ manage: boolean, interfaces: LanInterface[], saved: unknown }} state
 * @returns {{ value: string, hint: string, options: PickerOption[] | null }}  no options: read-only text
 */
export function lanPickerView({ manage, interfaces, saved }) {
  const chosen = isInterface(saved) ? saved : undefined;
  if (!manage) return { value: chosen ? label(chosen) : "Not set", hint: LAN_MANAGE_DENIED, options: null };
  /** @type {PickerOption[]} */
  const options = [
    { value: "", label: "Choose an interface…", choice: undefined },
    ...interfaces.map((entry) => ({ value: label(entry), label: label(entry), choice: entry })),
  ];
  const value = chosen ? label(chosen) : "";
  if (chosen && !options.some((option) => option.value === value))
    options.push({ value, label: `${value} - not present`, choice: chosen });
  return { value, hint: interfaces.length ? INTERFACE_HINT : NO_INTERFACES, options };
}
