// Small pure helpers several modules need.

/** A plain JSON object: not null, not an array. @param {unknown} value @returns {value is Record<string, any>} */
export const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);

/** The noun for `n` of them: "tab" for one, "tabs" for any other count. @param {number} n @param {string} noun */
export const pluralNoun = (n, noun) => (n === 1 ? noun : `${noun}s`);

/** "1 problem", "2 problems". @param {number} n @param {string} noun */
export const plural = (n, noun) => `${n} ${pluralNoun(n, noun)}`;
