/** @type {readonly ["rookie", "champion", "ultimate", "mega"]} */
export const FORMS = Object.freeze(["rookie", "champion", "ultimate", "mega"]);
/** @type {Readonly<Record<string, readonly number[]>>} */
export const PROFILES = Object.freeze({
  quadruped: Object.freeze([0, 1, 1.2, 0]),
  biped: Object.freeze([1, 1, 1.5, Math.PI / 2]),
  serpentine: Object.freeze([2, 1, 1.8, Math.PI / 3]),
  avian: Object.freeze([1, 1, 1.4, Math.PI / 2]),
  aquatic: Object.freeze([1, 1, 1.7, Math.PI]),
  insectoid: Object.freeze([1, 1, 1.1, Math.PI / 2]),
  compact_dragon: Object.freeze([0, 1, 1.6, 0]),
  grub: Object.freeze([1, 2, 2, Math.PI / 2]),
  hatchling: Object.freeze([0, 1, 1.3, 0]),
  fry: Object.freeze([2, 1, 1.9, Math.PI]),
});
/** @param {unknown} key @returns {readonly number[] | null} */
export const gaitProfileOf = (key) =>
  typeof key === "string" && Object.hasOwn(PROFILES, key) ? (PROFILES[key] ?? null) : null;

/** @param {number} tier */
export function collapseForm(tier) {
  if (!Number.isInteger(tier) || tier < 0 || tier > 5) throw new RangeError("tier must be an integer from 0 to 5");
  return Math.floor((tier * FORMS.length) / 6);
}
/** @param {string} client @param {string} ticketId */
export const idleIdentityBytes = (client, ticketId) =>
  new TextEncoder().encode(`${[...client].length}:${client}${[...ticketId].length}:${ticketId}`);
/** @param {number} n */
export const roundEven = (n) => {
  const f = Math.floor(n),
    r = n - f;
  return r < 0.5 ? f : r > 0.5 ? f + 1 : f % 2 === 0 ? f : f + 1;
};
/** @param {string|null} gaitKey @param {Uint8Array|null} digestBytes @param {number} elapsedSeconds */
export function idleOffset(gaitKey, digestBytes, elapsedSeconds) {
  if (gaitKey === null) return { x: 0, y: 0 };
  const profile = gaitProfileOf(gaitKey);
  if (!profile) throw new Error(`unknown idle gait key: ${String(gaitKey)}`);
  if (!(digestBytes instanceof Uint8Array) || digestBytes.length !== 32)
    throw new TypeError("digestBytes must contain 32 bytes");
  const [xAmplitude, yAmplitude, period, yPhase] = profile;
  let bits = 0n;
  for (const byte of digestBytes.subarray(0, 8)) bits = (bits << 8n) | BigInt(byte);
  const phase = (Number(bits) / 2 ** 64) * (2 * Math.PI) + (2 * Math.PI * elapsedSeconds) / period;
  const x = roundEven(xAmplitude * Math.sin(phase));
  const y = roundEven(yAmplitude * Math.sin(phase + yPhase));
  return { x: Object.is(x, -0) ? 0 : x, y: Object.is(y, -0) ? 0 : y };
}
