import { createHash } from "node:crypto";
import { requestFingerprint } from "./board-art-live-cache.mjs";
import { LIVE_FILES, LiveRequestSkipped, MAX_TRANSFERS } from "./board-art-transport.mjs";
import { ROSTER_STATE } from "./public/lib/kinds.js";

/** @param {string} client @param {string} ticketId */
export function liveIdentity(client, ticketId) {
  if (!wellFormed(client) || !wellFormed(ticketId) || client.includes(":") || ticketId.includes(":")) return null;
  const wire = createHash("sha256").update(`${client}:${ticketId}`, "utf8").digest();
  const alias = wire.subarray(0, 8).toString("hex");
  return {
    alias,
    fingerprint: requestFingerprint(client, ticketId),
  };
}

/** @param {string} client @param {string} ticketId @param {string[]} families */
export function liveProfile(client, ticketId, families) {
  const identity = liveIdentity(client, ticketId);
  return identity ? profileFor(identity.alias, families) : null;
}

/** @param {string} alias @param {string[]} families */
function profileFor(alias, families) {
  if (!families.length) return null;
  return families[Number(BigInt(`0x${alias}`) % BigInt(families.length))] ?? null;
}

/** @param {string} value */
function wellFormed(value) {
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

const LEASE_MS = 45_000;
const MAX_LEASES = 64;
const MAX_ALIASES = 64;
const RETRY_MS = 15_000;
const MAX_RETRY_MS = 120_000;

/** @typedef {ReturnType<ReturnType<typeof import("./cw_feed.mjs").createFeed>["snapshot"]>["board"]} FeedBoard */
/** @typedef {Pick<FeedBoard["sources"]["tasks"],"attemptAt"|"settledAt"|"dataAt"|"ok"|"stale">} Source */
/** @typedef {Pick<NonNullable<FeedBoard["latestSettlements"]["tasks"]>,"attemptAt"|"settledAt"|"ok">} Settlement */
/**
 * @typedef {Pick<FeedBoard,"instanceId"|"sequence"|"roster"> & {
 *  clients:Array<{tickets:Array<{client:string,ticketId:string}>}>,
 *  sources:Record<"tasks"|"peek",Source>,
 *  latestSettlements:Record<"tasks"|"peek",Settlement|null>
 * }} Board
 */
/** @typedef {{snapshot:()=>{board:Board},onRosterSettlement:(observer:()=>void)=>()=>void}} Feed */
/** @typedef {ReturnType<typeof import("./board-art-live-cache.mjs").createLiveCache>} Cache */
/** @typedef {Pick<ReturnType<typeof import("./board-art-transport.mjs").createBoardArtTransport>,"mint"|"familyStatus"|"familyAsset">} Transport */
/** @typedef {{client:string,ticketId:string,alias:string,fingerprint:string}} Ticket */
/** @typedef {{ticket:Ticket,phase:"mint"|"status"|"terminal",ready:boolean,delay:number,due:number,started:number}} Entry */

/** @param {Board} board */
function authoritative(board) {
  // Live art also requires both latest settlements to belong to the committed pair.
  return (
    board.roster.state === ROSTER_STATE.PAIRED &&
    !board.roster.stale &&
    Number.isFinite(board.roster.publishedAt) &&
    /** @type {const} */ (["tasks", "peek"]).every((name) => {
      const source = board.sources[name];
      const latest = board.latestSettlements[name];
      return (
        source.ok &&
        !source.stale &&
        Number.isFinite(source.settledAt) &&
        Number.isFinite(source.dataAt) &&
        latest?.ok === true &&
        latest.attemptAt === source.attemptAt &&
        latest.settledAt === source.settledAt
      );
    })
  );
}

/** @param {Board} board @param {typeof liveIdentity} identify */
function selectTickets(board, identify) {
  /** @type {Map<string,Ticket|null>} */ const aliases = new Map();
  const tuples = new Set();
  for (const { tickets } of board.clients) {
    for (const { client, ticketId } of tickets) {
      const tuple = JSON.stringify([client, ticketId]);
      if (tuples.has(tuple)) continue;
      tuples.add(tuple);
      const identity = identify(client, ticketId);
      if (!identity) continue;
      aliases.set(identity.alias, aliases.has(identity.alias) ? null : { client, ticketId, ...identity });
    }
  }
  return [...aliases.values()]
    .filter((ticket) => ticket !== null)
    .sort((a, b) => compare(a.client, b.client) || compare(a.ticketId, b.ticketId))
    .slice(0, MAX_ALIASES);
}

/** @param {string} a @param {string} b */
const compare = (a, b) => (a < b ? -1 : a === b ? 0 : 1);

/**
 * @param {{
 *  feed:Feed, cache:Cache, transport:Transport, profiles:(signal:AbortSignal)=>Promise<string[]|null>,
 *  now?:()=>number, identify?:typeof liveIdentity
 * }} options
 */
export function createBoardArtLive({
  feed,
  cache,
  transport,
  profiles,
  now = () => performance.now(),
  identify = liveIdentity,
}) {
  /** @type {Map<string,number>} */ const leases = new Map();
  /** @type {Map<string,Entry>} */ let entries = new Map();
  /** @type {Map<string,{entry:Entry, controller:AbortController}>} */ const flights = new Map();
  /** @type {ReturnType<typeof setTimeout>|undefined} */ let timer;
  /** @type {(() => void)|undefined} */ let unsubscribe;
  /** @type {{instanceId:string,sequence:number,authorized:boolean}|null} */ let generation = null;
  let ordinal = 0;
  let visibilityEpoch = 0;

  function reconcile() {
    const at = now();
    for (const [lease, expiry] of leases) if (expiry <= at) leases.delete(lease);
    const board = feed.snapshot().board;
    const authorized = authoritative(board);
    if (
      generation?.instanceId !== board.instanceId ||
      generation.sequence !== board.sequence ||
      generation.authorized !== authorized
    ) {
      const sameInstance = generation?.instanceId === board.instanceId;
      /** @type {Map<string,Entry>} */ const next = new Map();
      for (const ticket of selectTickets(board, identify)) {
        const previous = sameInstance ? entries.get(ticket.alias) : undefined;
        // During a gap, retain only terminal decisions for the committed roster.
        if (previous?.ticket.fingerprint === ticket.fingerprint && (authorized || previous.phase === "terminal")) {
          next.set(ticket.alias, previous);
        } else if (authorized) {
          next.set(ticket.alias, { ticket, phase: "mint", ready: false, delay: RETRY_MS, due: 0, started: 0 });
        }
      }
      generation = { instanceId: board.instanceId, sequence: board.sequence, authorized };
      entries = next;
    }
    for (const [alias, flight] of flights) {
      if (!leases.size || entries.get(alias) !== flight.entry) flight.controller.abort();
    }
    if (!leases.size) {
      visibilityEpoch++;
      for (const entry of entries.values()) entry.ready = false;
    }
    if (!leases.size && !entries.size && unsubscribe) {
      unsubscribe();
      unsubscribe = undefined;
    }
  }

  function scheduleExpiry() {
    clearTimeout(timer);
    if (!leases.size) return;
    timer = setTimeout(
      () => {
        reconcile();
        scheduleExpiry();
      },
      Math.max(1, Math.ceil(Math.min(...leases.values()) - now())),
    );
    timer.unref();
  }

  /** @param {Entry} entry */
  function backoff(entry) {
    entry.due = now() + entry.delay;
    entry.delay = Math.min(MAX_RETRY_MS, entry.delay * 2);
  }

  /** @param {Entry} entry @param {AbortController} controller */
  async function advance(entry, controller) {
    const { ticket } = entry;
    const { alias } = ticket;
    const { signal } = controller;
    const current = () => {
      reconcile();
      return !signal.aborted && leases.size > 0 && entries.get(alias) === entry;
    };
    const options = { signal, current };
    try {
      const cached = await cache.lookup(ticket);
      if (!current() || cached === "conflict") return;
      if (cached === "ready") {
        entry.ready = true;
        entry.phase = "status";
        return;
      }
      if (entry.phase === "mint") {
        const families = await profiles(signal);
        if (!current()) return;
        const profile = profileFor(alias, families ?? []);
        if (!profile) throw new Error("missing verified profiles");
        const available = await cache.lookup(ticket);
        if (!current()) return;
        if (available !== "miss") {
          entry.ready = available === "ready";
          if (entry.ready) entry.phase = "status";
          return;
        }
        const result = await transport.mint(alias, profile, {
          signal,
          current: () => {
            if (!current()) return false;
            // Once the POST can go out, a lost response is an uncertain acceptance.
            entry.phase = "status";
            return true;
          },
        });
        if (!current()) return;
        if (result === 400) entry.phase = "terminal";
        else if (result === 503) {
          entry.phase = "mint";
          backoff(entry);
        }
        return;
      }
      const result = await transport.familyStatus(alias, options);
      if (!current()) return;
      if (!result) {
        entry.phase = "mint";
        backoff(entry);
      } else if (result.state === "failed") {
        entry.phase = "terminal";
      } else if (result.state === "ready") {
        const assets = new Map();
        for (const path of LIVE_FILES) {
          if (!current()) return;
          assets.set(path, await transport.familyAsset(alias, path, options));
        }
        if (!current()) return;
        const saved = await cache.publish(ticket, assets, current, () => {
          reconcile();
          return new Set(entries.keys());
        });
        if (current()) {
          entry.ready = saved;
          if (saved) entry.delay = RETRY_MS;
        }
      } else {
        entry.delay = RETRY_MS;
      }
    } catch (error) {
      if (!(error instanceof LiveRequestSkipped) && current()) backoff(entry);
    }
  }

  function startDue() {
    const at = now();
    const candidates = [...entries.values()]
      .filter(
        (entry) => !entry.ready && entry.phase !== "terminal" && at >= entry.due && !flights.has(entry.ticket.alias),
      )
      .sort((a, b) => a.started - b.started);
    for (const entry of candidates.slice(0, MAX_TRANSFERS - flights.size)) {
      const { alias } = entry.ticket;
      const controller = new AbortController();
      entry.started = ++ordinal;
      flights.set(alias, { entry, controller });
      void advance(entry, controller)
        .catch(() => {})
        .finally(() => {
          flights.delete(alias);
        });
    }
  }

  return {
    /** @param {string} lease @param {boolean} visible */
    demand(lease, visible) {
      if (!visible) {
        leases.delete(lease);
        reconcile();
        scheduleExpiry();
        return [];
      }
      reconcile();
      if (leases.size >= MAX_LEASES && !leases.has(lease)) return null;
      leases.set(lease, now() + LEASE_MS);
      unsubscribe ??= feed.onRosterSettlement(reconcile);
      scheduleExpiry();
      startDue();
      return [...entries.values()]
        .filter((entry) => entry.ready)
        .map(({ ticket: { client, ticketId, alias } }) => ({
          client,
          ticketId,
          alias,
        }));
    },

    /** @param {string} alias @param {string} path */
    async read(alias, path) {
      reconcile();
      const entry = entries.get(alias);
      if (!leases.size || !entry?.ready) return null;
      const epoch = visibilityEpoch;
      const bytes = await cache.read(entry.ticket, path);
      reconcile();
      if (!leases.size || visibilityEpoch !== epoch || entries.get(alias) !== entry || !entry.ready) return null;
      if (!bytes) entry.ready = false;
      return bytes;
    },
  };
}
