// Keyboard and focus helpers for e2e tests that drive a terminal pane.

/**
 * Puts keyboard focus in the terminal of the active tab's focused pane (clicks its `.xterm`).
 * @param {import("playwright-core").Page} page
 */
export async function focusTerminal(page) {
  await page.locator(".tabview.active .pane.focused .xterm").first().click();
}

/**
 * Types into the terminal of the focused pane: focuses it, then presses the key chord
 * (playwright syntax, e.g. "Control+Shift+T" or "Enter").
 * @param {import("playwright-core").Page} page
 * @param {string} keys
 */
export async function pressInTerminal(page, keys) {
  await focusTerminal(page);
  await page.keyboard.press(keys);
}

/**
 * Sends a key chord to the window as native input (webContents.sendInputEvent), the way the
 * operating system delivers a physical key. Needed for shortcuts handled in the Electron main
 * process: Playwright's page.keyboard dispatches through CDP, which never reaches the window's
 * `before-input-event`. Pass the chord in Electron accelerator syntax, e.g. "Control+Alt+R".
 * @param {import("playwright-core").ElectronApplication} app
 * @param {string} chord
 */
export async function pressNativeKey(app, chord) {
  const parts = chord.split("+");
  const keyCode = /** @type {string} */ (parts.pop());
  const modifiers = parts.map((m) => m.toLowerCase());
  await app.evaluate(
    ({ BrowserWindow }, { keyCode, modifiers }) => {
      const contents = BrowserWindow.getAllWindows()[0]?.webContents;
      if (!contents) throw new Error("no window to send a key to");
      const event = { keyCode, modifiers: /** @type {never} */ (modifiers) };
      contents.sendInputEvent({ type: "keyDown", ...event });
      contents.sendInputEvent({ type: "keyUp", ...event });
    },
    { keyCode, modifiers },
  );
}
