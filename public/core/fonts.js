// The bundled monospace face (styles/fonts.css) has to be loaded before xterm measures a cell:
// measured against the fallback font, every pane's grid is the wrong size until something resizes
// it. Nothing here may block boot: a face that fails or is slow just leaves the fallback stack
// (--font-mono in tokens.css) showing. A face that arrives after boot gave up (a phone on a slow
// link: the file is about 500 KB) is announced to onMonoFontLate listeners, so open terminals can
// measure again.

const FACE = '"Monaspace Neon"';
const GIVE_UP_MS = 3000;

/** @type {Set<() => void>} */
const lateListeners = new Set();

/** Calls `listener` if the face finishes loading after `loadMonoFont` gave up on it. */
export function onMonoFontLate(/** @type {() => void} */ listener) {
  lateListeners.add(listener);
}

/** @returns {Promise<boolean>} whether the bundled face is loaded; false means the fallback shows */
export async function loadMonoFont() {
  const fonts = document.fonts;
  if (!fonts) return false;
  const request = fonts.load(`1em ${FACE}`).catch(() => []);
  let gaveUp = false;
  const loaded = await Promise.race([
    request,
    new Promise((resolve) =>
      setTimeout(() => {
        gaveUp = true;
        resolve([]);
      }, GIVE_UP_MS),
    ),
  ]);
  if (gaveUp) {
    void request.then((faces) => {
      if (faces.length > 0) for (const listener of lateListeners) listener();
    });
  }
  return loaded.length > 0;
}
