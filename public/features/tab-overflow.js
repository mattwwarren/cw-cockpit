// Tab strip overflow: no scrollbar; "‹" / "›" buttons appear only while the tabs overflow and disable
// at the ends; the mouse wheel scrolls the strip sideways. Keeping the active tab in view lives in
// tab-groups.js (scrollTabIntoView), which activateTab calls.
import { addTabBtn, tabsLeftBtn as left, tabsRightBtn as right, tabsEl } from "../core/dom.js";

const SCROLL_FRACTION = 0.8;
// Browsers report line-based wheels (most Linux mice) in lines, not pixels.
const LINE_PX = 16;

const prefersReducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function initTabOverflow() {
  let frame = 0;

  function update() {
    frame = 0;
    // Read focus before touching the arrows: hiding the focused one drops focus to the page.
    const focused = document.activeElement === left ? left : document.activeElement === right ? right : null;
    const overflowing = tabsEl.scrollWidth > tabsEl.clientWidth;
    // The arrows take room from the strip. That cannot make them flicker: once shown they keep the
    // strip narrower, so it stays overflowing until the tabs shrink by the arrows' own width.
    left.hidden = !overflowing;
    right.hidden = !overflowing;
    const atStart = tabsEl.scrollLeft <= 0;
    const atEnd = tabsEl.scrollLeft + tabsEl.clientWidth >= tabsEl.scrollWidth - 1;
    left.disabled = atStart;
    right.disabled = atEnd;
    // A focused arrow that just disabled or hid would drop keyboard focus to the page: hand it to the
    // other arrow, or to "+" when neither can take it.
    if (focused && (focused.hidden || focused.disabled)) {
      const other = focused === left ? right : left;
      (other.hidden || other.disabled ? addTabBtn : other).focus();
    }
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  /** @param {1 | -1} direction */
  const scrollBy = (direction) =>
    tabsEl.scrollBy({
      left: direction * tabsEl.clientWidth * SCROLL_FRACTION,
      behavior: prefersReducedMotion() ? "auto" : "smooth",
    });
  left.addEventListener("click", () => scrollBy(-1));
  right.addEventListener("click", () => scrollBy(1));

  tabsEl.addEventListener(
    "wheel",
    (event) => {
      // Only a mostly-vertical wheel is converted; a trackpad's sideways swipe already scrolls.
      if (event.ctrlKey || tabsEl.scrollWidth <= tabsEl.clientWidth || Math.abs(event.deltaY) <= Math.abs(event.deltaX))
        return;
      event.preventDefault();
      tabsEl.scrollLeft += event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * LINE_PX : event.deltaY;
    },
    { passive: false },
  );

  tabsEl.addEventListener("scroll", schedule, { passive: true });
  new ResizeObserver(schedule).observe(tabsEl);
  // Tabs and groups come and go, fold, and change their labels without resizing the strip itself.
  new MutationObserver(schedule).observe(tabsEl, {
    childList: true,
    subtree: true,
    characterData: true,
    attributeFilter: ["hidden"],
  });
  update();
}
