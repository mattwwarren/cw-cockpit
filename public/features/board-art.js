import {
  backgroundPath,
  dimensions,
  manifestPath,
  meta,
  normalizeMetadata,
  readFamilies,
  readIndex,
  responseBytes,
  sizeLimit,
  sprite,
} from "../lib/board/art-assets.js";
import { bindArtIdentity } from "../lib/board/art-identity.js";
import { keyOf, ticketOrder } from "../lib/board/identity.js";
import { FORMS } from "../lib/board/idle.js";
import { createBoardBitmapCache } from "./board-bitmap-cache.js";

const root = "/api/board-art";
const indexPath = "index.json";
const liveNamespace = "family";
const liveFamilyPath = (alias) => `${liveNamespace}/${alias}`;
const livePathPattern = new RegExp(`^${liveNamespace}/([a-f0-9]{16})/(?:metadata\\.json|[0-3]\\.png)$`);

export function createBoardArt({
  query = "",
  fetchArt = globalThis.fetch,
  decode = globalThis.createImageBitmap,
  changed = () => {},
  staged = (_key, _family) => {},
  budget = undefined,
  allowance = undefined,
} = {}) {
  const cache = createBoardBitmapCache({ budget, allowance });
  const jobs = new Map();
  const misses = new Set();
  const pendingRetries = new Map();
  const retried = new Set();
  const metadata = new Map();
  const bindings = new Map();
  let visible = false;
  let disposed = false;
  let index = null;
  let families = null;
  let needs = [];
  let wanted = new Set();
  let active = new Map();
  let retained = new Set();
  const live = new Map();
  const livePaths = (alias) => [meta(liveFamilyPath(alias)), ...FORMS.map((_, i) => sprite(liveFamilyPath(alias), i))];
  const liveAlias = (path) => livePathPattern.exec(path)?.[1] ?? null;

  function forget(alias) {
    live.delete(alias);
    for (const path of livePaths(alias)) {
      jobs.get(path)?.abort();
      metadata.delete(path);
      misses.delete(path);
      retried.delete(path);
      const retry = pendingRetries.get(path);
      retry?.cancel();
      retry?.settle?.();
      pendingRetries.delete(path);
    }
  }

  function pruneLive() {
    for (const [alias, entry] of live) {
      if (entry.complete ? !retained.has(alias) : !visible || active.get(entry.key) !== entry.incarnation)
        forget(alias);
    }
  }

  function publish() {
    for (const [alias, entry] of live) {
      if (entry.complete || active.get(entry.key) !== entry.incarnation) continue;
      const [sidecar, ...forms] = livePaths(alias);
      if (!metadata.has(sidecar) || !forms.every((path) => cache.get(path))) continue;
      entry.complete = true;
      retained.add(alias);
      staged(entry.key, alias);
      changed();
    }
  }

  async function read(path, controller) {
    const isIndex = path === indexPath;
    const isLive = Boolean(liveAlias(path));
    const length = isIndex || isLive ? null : index.files.get(path);
    if (!isIndex && length === undefined) throw new Error("Board art path is not indexed");
    const url = isIndex || isLive ? `${root}/${path}` : `${root}/${index.revision}/${path}`;
    const png = path.endsWith(".png");
    const signal = isLive ? AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]) : controller.signal;
    const response = await fetchArt(`${url}?${query}`, { signal, redirect: "error" });
    const bytes = await responseBytes(
      response,
      png ? "image/png" : "application/json",
      length ?? sizeLimit(path),
      length,
    );
    signal.throwIfAborted();
    if (!png) return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return bytes;
  }

  async function load(path, controller, retry) {
    let notify = false;
    let settle = retry?.settle;
    let bitmap;
    let keep = false;
    const releaseClaim = () => {
      settle?.();
      settle = null;
    };
    if (retry) controller.signal.addEventListener("abort", releaseClaim, { once: true });
    try {
      const value = await read(path, controller).finally(() =>
        controller.signal.removeEventListener("abort", releaseClaim),
      );
      if (controller.signal.aborted) return;
      if (path === indexPath) index = readIndex(value);
      else if (path === manifestPath) families = readFamilies(value, index.files);
      else if (path.endsWith(".json")) {
        metadata.set(path, normalizeMetadata(value, Boolean(liveAlias(path))));
        notify = true;
      } else {
        const { width, height } = dimensions(value, path === backgroundPath);
        const cost = width * height * 4;
        if (retry && retry.cost !== cost) throw new Error("Board PNG dimensions changed on retry");
        settle ??= cache.reserve(path, cost);
        if (!settle && liveAlias(path)) throw new Error("Live art exceeds bitmap allowance");
        if (!settle) {
          const pending = { cost, settle: null, cancel: null };
          pending.cancel =
            !retried.has(path) &&
            cache.waitForRelease(path, cost, (grant) => {
              if (grant) pending.settle = grant;
              else {
                pendingRetries.delete(path);
                misses.add(path);
              }
              queueMicrotask(reconcile);
            });
          if (pending.cancel) pendingRetries.set(path, pending);
          else misses.add(path);
          return;
        }
        bitmap = await decode(new Blob([value], { type: "image/png" }));
        if (controller.signal.aborted) return;
        if (bitmap.width !== width || bitmap.height !== height) throw new Error("Board decode dimensions changed");
        keep = wanted.has(path);
        notify = keep;
      }
    } catch {
      if (!controller.signal.aborted) {
        const alias = liveAlias(path);
        if (alias) forget(alias);
        else misses.add(path);
      }
    } finally {
      if (retry && !controller.signal.aborted) retried.add(path);
      settle?.(bitmap, keep);
      jobs.delete(path);
      if (visible && !disposed) {
        publish();
        if (notify || (path === manifestPath && families)) changed();
        reconcile();
      }
    }
  }

  function reconcile() {
    if (disposed) return;
    pruneLive();
    const paths = new Set();
    if (!index) paths.add(indexPath);
    else if (!families) paths.add(manifestPath);
    else {
      paths.add(backgroundPath);
      const keys = new Set([...needs.map((need) => need.key), ...active.keys()]);
      // Keep completed live identity bindings through folds and visibility loss.
      for (const entry of live.values()) keys.add(entry.key);
      for (const key of bindings.keys()) if (!keys.has(key)) bindings.delete(key);
      for (const row of [...needs, ...active.values()].sort(ticketOrder)) {
        const { key, client, ticketId } = row;
        if (bindings.has(key)) continue;
        const binding = { promise: null, family: null, idleDigest: null, alias: null };
        bindings.set(key, binding);
        binding.promise = bindArtIdentity(client, ticketId, families).then(
          (result) => {
            if (disposed || bindings.get(key) !== binding) return;
            Object.assign(binding, result);
            reconcile();
          },
          () => {},
        );
      }
      for (const { key, from, to, base } of needs) {
        if (base === false) continue;
        const family = bindings.get(key)?.family;
        if (!family) continue;
        paths.add(meta(family));
        paths.add(sprite(family, from));
        paths.add(sprite(family, to));
      }
      for (const alias of live.keys()) for (const path of livePaths(alias)) paths.add(path);
    }
    wanted = paths;
    cache.retain(paths);
    for (const [path, controller] of jobs) if (!paths.has(path)) controller.abort();
    for (const [path, retry] of pendingRetries) {
      if (paths.has(path)) continue;
      retry.cancel();
      retry.settle?.();
      pendingRetries.delete(path);
    }
    if (!visible) return;
    for (const path of paths) {
      if (jobs.size >= 4) break;
      const retry = pendingRetries.get(path);
      if (jobs.has(path) || misses.has(path) || metadata.has(path) || cache.get(path)) continue;
      if (retry && !retry.settle) continue;
      if (retry) pendingRetries.delete(path);
      const controller = new AbortController();
      jobs.set(path, controller);
      void load(path, controller, retry);
    }
  }

  return {
    demand(value) {
      if (
        needs.length === value.length &&
        needs.every(
          (need, i) =>
            need.key === value[i].key &&
            need.from === value[i].from &&
            need.to === value[i].to &&
            need.base === value[i].base,
        )
      )
        return;
      needs = value;
      reconcile();
    },
    setVisible(value) {
      if (disposed || visible === value) return;
      visible = value;
      if (value) reconcile();
      else {
        for (const retry of pendingRetries.values()) retry.cancel();
        for (const controller of jobs.values()) controller.abort();
        for (const retry of pendingRetries.values()) retry.settle?.();
        pendingRetries.clear();
        active.clear();
        reconcile();
      }
    },
    configured: () => Boolean(families),
    setRoster(rows, familiesToKeep) {
      if (
        rows.length === active.size &&
        rows.every((row) => active.has(row.key)) &&
        retained.size === familiesToKeep.size &&
        [...familiesToKeep].every((alias) => retained.has(alias))
      )
        return;
      active = new Map(rows.map((row) => [row.key, active.get(row.key) ?? { ...row }]));
      retained = new Set(familiesToKeep);
      reconcile();
    },
    captureReady() {
      const epoch = new Map(active);
      return async (entries, current = () => true) => {
        const unique = new Map();
        for (const entry of entries) {
          const key = keyOf(entry.ticketId, entry.client);
          if (!epoch.has(key)) continue;
          const previous = unique.get(key);
          unique.set(key, previous === undefined || previous === entry.alias ? entry.alias : null);
        }
        await Promise.all([...epoch.keys()].map((key) => bindings.get(key)?.promise));
        if (!current()) return;
        for (const incarnation of [...epoch.values()].sort(ticketOrder)) {
          const key = incarnation.key;
          const alias = unique.get(key);
          if (
            !visible ||
            disposed ||
            active.get(key) !== incarnation ||
            !alias ||
            bindings.get(key)?.alias !== alias ||
            live.has(alias)
          )
            continue;
          if ([...active.keys()].some((other) => other !== key && bindings.get(other)?.alias === alias)) continue;
          live.set(alias, { key, incarnation, complete: false });
        }
        reconcile();
      };
    },
    lookup(key, from, to, family = null) {
      const binding = bindings.get(key);
      if (!binding?.family) return null;
      const name = family ? liveFamilyPath(family) : binding.family;
      return {
        ...metadata.get(meta(name)),
        idleDigest: binding.idleDigest,
        images: {
          [from]: cache.get(sprite(name, from)),
          [to]: cache.get(sprite(name, to)),
        },
      };
    },
    background: () => cache.get(backgroundPath),
    dispose() {
      this.setVisible(false);
      disposed = true;
      needs = [];
      bindings.clear();
      metadata.clear();
      live.clear();
      cache.dispose();
    },
  };
}
