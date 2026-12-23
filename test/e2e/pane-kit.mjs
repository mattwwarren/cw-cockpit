// Shared helpers for the pane-mobility e2e files (pane-tree, pane-move, pane-menu, pane-drag,
// pane-scenario). Extends flows.mjs: it imports from it and redefines nothing. Page-side code reaches
// the app's own modules the way tab-ownership.e2e.mjs does: through the URL of the page's module script.
//
// Pane keys (`tmux:<name>`) are stable across a reload, so they identify panes in assertions.

import { until, waitForPrompt } from "./flows.mjs";

/** @typedef {import("./flows.mjs").Cockpit} Cockpit */

/**
 * @typedef {object} PaneInfo
 * @property {boolean} exists  the pane is still in the app's pane map
 * @property {boolean} closed
 * @property {boolean} wsOpen  its socket is open
 * @property {string | null} keep  the `data-keep` mark on its `.xterm` element (see markPanes)
 * @property {number} tab  index in state.tabList, -1 when it belongs to no tab
 * @property {boolean} inDocument
 * @property {boolean} focused  has the `.focused` class
 * @property {boolean} termFocused  keyboard focus is inside its terminal
 * @property {string} label  the pane's label
 */

/**
 * @typedef {object} TabInfo
 * @property {string[]} keys  pane keys in layout-tree order
 * @property {string[]} domKeys  pane keys in the order the panes appear in the tab's DOM
 * @property {string | null} focus
 * @property {"row" | "col" | null} rootDir  the root split's direction, null for a lone pane
 * @property {number | null} rootRatio  the root split's ratio, null for a lone pane
 * @property {string[]} flexes  `style.flex` of each pane element in DOM order
 * @property {boolean} active
 * @property {string} label
 */

/** The `src` of the page's module script: the base for importing app modules in the page. */
export async function appBase(/** @type {Cockpit} */ c) {
  return c.page.evaluate(() => /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src);
}

/**
 * Imports an app module in the page and calls one of its exports. An argument `{ pane: key }` is
 * replaced by that pane, `{ tab: n }` by `state.tabList[n]`, `{ node: key }` by that pane's layout
 * node, `{ root: n }` by `state.tabList[n].root`; anything else is passed through. Only a
 * boolean, number, string or undefined result comes back; any other result comes back as null.
 * @param {Cockpit} c
 * @param {string} modulePath  relative to the app root, e.g. "features/pane-move.js"
 * @param {string} exportName
 * @param {...unknown} args
 * @returns {Promise<unknown>}
 */
export async function callApp(c, modulePath, exportName, ...args) {
  return c.page.evaluate(
    async ({ modulePath, exportName, args }) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const mod = await import(new URL(modulePath, base).href);
      const real = args.map((/** @type {any} */ a) => {
        if (a && typeof a === "object") {
          if ("pane" in a) return state.panes.get(a.pane);
          if ("tab" in a) return state.tabList[a.tab];
          if ("node" in a) return state.panes.get(a.node)?.node;
          if ("root" in a) return state.tabList[a.root]?.root;
        }
        return a;
      });
      const out = await mod[exportName](...real);
      return out === undefined || out === null || ["boolean", "number", "string"].includes(typeof out) ? out : null;
    },
    { modulePath, exportName, args },
  );
}

/** What the page knows about one pane (see PaneInfo). @param {Cockpit} c @param {string} key @returns {Promise<PaneInfo>} */
export async function paneInfo(c, key) {
  return c.page.evaluate(async (key) => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const pane = state.panes.get(key);
    if (!pane)
      return {
        exists: false,
        closed: true,
        wsOpen: false,
        keep: null,
        tab: -1,
        inDocument: false,
        focused: false,
        termFocused: false,
        label: "",
      };
    return {
      exists: true,
      closed: Boolean(pane.closed),
      wsOpen: pane.ws?.readyState === WebSocket.OPEN,
      keep: pane.el.querySelector(".xterm")?.getAttribute("data-keep") ?? null,
      tab: state.tabList.indexOf(pane.tab),
      inDocument: pane.el.isConnected,
      focused: pane.el.classList.contains("focused"),
      termFocused: pane.el.contains(document.activeElement) && document.activeElement?.tagName === "TEXTAREA",
      label: pane.label,
    };
  }, key);
}

/** What the page knows about tab `n` of state.tabList (see TabInfo). @param {Cockpit} c @param {number} n @returns {Promise<TabInfo>} */
export async function tabInfo(c, n) {
  return c.page.evaluate(async (n) => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const { leavesOf } = await import(new URL("lib/layout.js", base).href);
    const tab = state.tabList[n];
    if (!tab) throw new Error(`no tab ${n}`);
    const keyOfEl = (/** @type {Element} */ el) => [...state.panes.values()].find((p) => p.el === el)?.key;
    const paneEls = [...tab.view.querySelectorAll(".pane")];
    return {
      keys: leavesOf(tab.root).map((/** @type {{ key: string }} */ p) => p.key),
      domKeys: paneEls.map(keyOfEl),
      focus: tab.focus?.key ?? null,
      rootDir: tab.root.type === "split" ? tab.root.dir : null,
      rootRatio: tab.root.type === "split" ? tab.root.ratio : null,
      flexes: paneEls.map((el) => /** @type {HTMLElement} */ (el).style.flex),
      active: state.activeTab === tab,
      label: tab.label.textContent ?? "",
    };
  }, n);
}

/** Index of the active tab in state.tabList (-1 when none). @param {Cockpit} c */
export async function activeTabIndex(c) {
  return c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    return state.tabList.indexOf(state.activeTab);
  });
}

/** Pane keys of tab `tabIndex` (default: the active tab) in layout order. @param {Cockpit} c @param {number} [tabIndex] */
export async function paneKeys(c, tabIndex) {
  const n = tabIndex ?? (await activeTabIndex(c));
  return (await tabInfo(c, n)).keys;
}

/** The first pane key of each tab in state.tabList order. @param {Cockpit} c @returns {Promise<string[]>} */
export async function tabKeys(c) {
  return c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const { leavesOf } = await import(new URL("lib/layout.js", base).href);
    return state.tabList.map((/** @type {{ root: unknown }} */ t) => leavesOf(t.root)[0].key);
  });
}

/** Clicks "split right" on the focused pane, waits for the new pane and its prompt. @param {Cockpit} c */
async function split(c, direction) {
  const before = await paneCount(c);
  await c.page.locator(`.tabview.active .pane.focused .splitbtn[aria-label='split ${direction}']`).click();
  let now = before;
  await until(
    () => `the new pane (E2E-SPLIT-TIMEOUT: ${before} panes before the split, ${now} now)`,
    async () => {
      now = await paneCount(c);
      return now === before + 1;
    },
  );
  await waitForPrompt(c);
}

/** Clicks "split right" on the focused pane, waits for its prompt. @param {Cockpit} c */
export const splitRight = (c) => split(c, "right");

/** Clicks "split down" on the focused pane, waits for its prompt. @param {Cockpit} c */
export const splitDown = (c) => split(c, "down");

/** Panes in the active tab. @param {Cockpit} c */
export const paneCount = (c) => c.page.locator(".tabview.active .pane").count();

/** Tabs in the strip. @param {Cockpit} c */
export const tabCount = (c) => c.page.locator("#tabs .tab").count();

/**
 * Marks each active-tab pane's `.xterm` element with `data-keep="<pane key>"` so a test can tell the
 * same element from a rebuilt one. Returns the keys. Attributes, not `dataset`, so tsc needs no cast.
 * @param {Cockpit} c
 * @returns {Promise<string[]>}
 */
export async function markPanes(c) {
  return c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const { leavesOf } = await import(new URL("lib/layout.js", base).href);
    const keys = [];
    for (const pane of leavesOf(state.activeTab.root)) {
      pane.el.querySelector(".xterm")?.setAttribute("data-keep", pane.key);
      keys.push(pane.key);
    }
    return keys;
  });
}

/** Sets the root split ratio of tab `n` and applies it (a test setup step, not a user action). @param {Cockpit} c @param {number} n @param {number} ratio */
export async function setRootRatio(c, n, ratio) {
  await c.page.evaluate(
    async ({ n, ratio }) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const { applyRatio } = await import(new URL("features/splits.js", base).href);
      const root = state.tabList[n].root;
      root.ratio = ratio;
      applyRatio(root);
    },
    { n, ratio },
  );
}

/**
 * Starts recording every write of `cockpit.layout.v1` in the page: for each write, the pane keys of
 * each saved tab. Read them with layoutWrites. Call once per page.
 * @param {Cockpit} c
 */
export async function recordLayoutWrites(c) {
  await c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { paneKey, specLeaves } = await import(new URL("lib/layout.js", base).href);
    const win = /** @type {any} */ (window);
    win.__layoutWrites = [];
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === "cockpit.layout.v1") {
        const saved = JSON.parse(value);
        win.__layoutWrites.push(
          saved.tabs.map((/** @type {{ root: unknown }} */ t) =>
            specLeaves(t.root).map((/** @type {{ k: string, id: string }} */ leaf) => paneKey(leaf.k, leaf.id)),
          ),
        );
      }
      return original.call(this, key, value);
    };
  });
}

/**
 * The layout writes recorded so far (one entry per write, one array per tab, pane keys inside),
 * clearing the list. @param {Cockpit} c
 * @returns {Promise<string[][][]>}
 */
export async function layoutWrites(c) {
  return c.page.evaluate(() => {
    const win = /** @type {any} */ (window);
    const writes = win.__layoutWrites ?? [];
    win.__layoutWrites = [];
    return writes;
  });
}

/**
 * Sets plain properties on a pane (a test setup step: `{ dir }` gives a split pane another workspace,
 * `{ server: true }` or `{ closed: true }` makes it a pane that must not move).
 * @param {Cockpit} c
 * @param {string} key
 * @param {Record<string, unknown>} props
 */
export async function patchPane(c, key, props) {
  await c.page.evaluate(
    async ({ key, props }) => {
      const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
      const { state } = await import(new URL("core/state.js", base).href);
      const pane = state.panes.get(key);
      if (!pane) throw new Error(`no pane ${key}`);
      Object.assign(pane, props);
    },
    { key, props },
  );
}

/** The directory of a pane. @param {Cockpit} c @param {string} key @returns {Promise<string>} */
export async function paneDir(c, key) {
  return c.page.evaluate(async (key) => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    return state.panes.get(key)?.dir ?? "";
  }, key);
}

/** The tab groups in strip order: their workspace (aria-label) and tab count. @param {Cockpit} c @returns {Promise<{ path: string, count: number }[]>} */
export async function groupInfo(c) {
  return c.page.evaluate(() =>
    [...document.querySelectorAll("#tabs .tabgroup")].map((group) => ({
      path: group.getAttribute("aria-label") ?? "",
      count: group.querySelectorAll(".tab").length,
    })),
  );
}

/** The tabs of each group in strip order, each as its first pane's key. @param {Cockpit} c @returns {Promise<string[][]>} */
export async function stripOrder(c) {
  return c.page.evaluate(async () => {
    const base = /** @type {HTMLScriptElement} */ (document.querySelector('script[type="module"]')).src;
    const { state } = await import(new URL("core/state.js", base).href);
    const { leavesOf } = await import(new URL("lib/layout.js", base).href);
    return [...document.querySelectorAll("#tabs .tabgroup")].map((group) =>
      [...group.querySelectorAll(".tab")].map(
        (box) => leavesOf(state.tabList.find((/** @type {{ el: Element }} */ t) => t.el === box).root)[0].key,
      ),
    );
  });
}
