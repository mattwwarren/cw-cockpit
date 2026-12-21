// The marker beside a setting that an environment variable is overriding: a small "$" button that
// shows what is overriding it (which variable, its value, and that it wins over the saved value) on
// hover and on keyboard focus. The saved value stays editable; the marker only says it is not the
// one in use. The button's name says it in words, so colour and the glyph never carry it alone, and the
// detail is its description. The detail can be hovered and Escape hides it without leaving the control
// (WCAG 1.4.13). It is placed against the window, not inside the scrolling form, so the form's edge
// never clips it: below the marker, or above it when there is no room below.
import { el } from "../../core/dom.js";

const MARGIN = 8;

/**
 * @param {{ env: string, value: string, id: string }} opts  id: a unique id for the detail text
 * @returns {HTMLElement}
 */
export function envMark({ env, value, id }) {
  const root = el("span", "ce-env");
  const mark = el("button", "ce-env-mark", "$");
  mark.type = "button";
  mark.setAttribute("aria-label", `Set by the environment variable ${env}`);
  mark.setAttribute("aria-describedby", id);
  const tip = el("span", "ce-env-tip");
  tip.id = id;
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  const line = el("span", "ce-env-line");
  line.append(el("code", "mono", env), " is set to ", el("code", "mono", value === "" ? "(empty)" : value), ".");
  tip.append(
    el("strong", "ce-env-title", "Set by an environment variable"),
    line,
    el(
      "span",
      "ce-env-line",
      "While it is set it overrides the value saved here, so this field is not the value in use. Unset it and restart Cockpit to use the saved value.",
    ),
  );
  root.append(mark, tip);

  let hovered = false;
  let focused = false;
  let dismissed = false;
  const place = () => {
    const at = mark.getBoundingClientRect();
    tip.style.left = `${MARGIN}px`; // measure at the widest it can be, not squeezed against the window's edge
    const left = Math.min(at.left, window.innerWidth - tip.offsetWidth - MARGIN);
    const fitsBelow = at.bottom + tip.offsetHeight + MARGIN <= window.innerHeight;
    tip.style.left = `${Math.max(MARGIN, left)}px`;
    tip.style.top = `${fitsBelow ? at.bottom : Math.max(MARGIN, at.top - tip.offsetHeight)}px`;
  };
  const sync = () => {
    const open = (hovered || focused) && !dismissed;
    if (open === !tip.hidden) return;
    tip.hidden = !open;
    if (open) {
      place();
      window.addEventListener("scroll", place, true);
    } else window.removeEventListener("scroll", place, true);
  };
  root.addEventListener("mouseenter", () => {
    hovered = true;
    sync();
  });
  root.addEventListener("mouseleave", () => {
    hovered = false;
    if (!focused) dismissed = false; // a detail dismissed by Escape stays away until neither hover nor focus remains
    sync();
  });
  mark.addEventListener("focus", () => {
    focused = true;
    sync();
  });
  mark.addEventListener("blur", () => {
    focused = false;
    if (!hovered) dismissed = false;
    sync();
  });
  root.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || tip.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    dismissed = true;
    sync();
  });
  return root;
}
