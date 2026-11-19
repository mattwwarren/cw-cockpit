// The words of the warning shown before a tab with running processes closes. Pure: no DOM.

const SHOWN = 4;

/**
 * @param {string[] | null} running  command names, or null when the check itself failed
 * @returns {{ title: string, body: string }}
 */
export function closeWarning(running) {
  if (running === null) {
    return {
      title: "Close this tab?",
      body: "The cockpit could not check whether anything is still running here. Closing the tab ends its terminals.",
    };
  }
  const names = [...new Set(running)];
  const shown = names.slice(0, SHOWN).join(", ");
  const extra = names.length - SHOWN;
  return {
    title: "End running processes?",
    body: `Closing this tab ends ${extra > 0 ? `${shown} and ${extra} more` : shown}.`,
  };
}
