// OSC 52 ("set the clipboard"), the way tmux hands a mouse copy to the outer terminal. Pure: no DOM.
//
// The payload is `Pc;Pd`: Pc names selections ("c", "p", "s", "0"-"7", or empty) and Pd is the
// text in base64. Pd "?" asks the terminal to send the clipboard back, which would hand any
// program in the pane whatever the operator last copied, so a read is never answered. An empty
// Pd means "clear", which is ignored too: only a real copy changes the operator's clipboard.

const SELECTIONS = /^[cps0-7]*$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * The text an OSC 52 payload asks to copy, or null when it is a read, a clear or malformed.
 * @param {string} data  everything between `ESC ] 52 ;` and the terminator
 * @returns {string | null}
 */
export function clipboardWrite(data) {
  const sep = data.indexOf(";");
  if (sep < 0) return null;
  const selections = data.slice(0, sep);
  const encoded = data.slice(sep + 1);
  if (!SELECTIONS.test(selections) || !BASE64.test(encoded) || encoded.length % 4 === 1) return null;
  let binary;
  try {
    binary = atob(encoded);
  } catch {
    return null;
  }
  const bytes = Uint8Array.from(binary, (ch) => ch.charCodeAt(0));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}
