import { randomBytes } from "node:crypto";
import { lstat, mkdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { verifyDirectory } from "./board-art-cache-claims.mjs";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  identityOf,
  syncCacheDirectory,
  syncParent,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";

const CHUNK = 150;
const ACTIVE = "replacement-active";
const RETIRING = "replacement-retiring";
const CLEANUP = ".cw-replacement-cleanup.";
const INTENT = /^\.cw-intent-(\d{3})-([A-Za-z0-9_-]{1,150})$/;
const BINDING = /^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/;
const CLEANUP_NAME =
  /^\.cw-replacement-cleanup\.(\d+)\.([a-f0-9]{32})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/;
/** @typedef {import('./board-art-cache-fs.mjs').ParentHandle} Parent */
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {{pid:number,token:string,identity:Identity}} Owner */

/** @param {string} name */
export const scratchName = (name) => /^\.cw-scratch-[a-f0-9]{24}$/.exec(name)?.[0] === name;

/** @param {string} path */
async function privateDirectory(path) {
  const identity = identityOf(await lstat(path, { bigint: true }));
  await verifyDirectory(path, identity);
  return identity;
}

/** @param {Parent} origin */
async function evidenceNames(origin) {
  await verifyParentHandle(origin);
  const names = (await directoryNames(origin.path, 4096)).filter(
    (name) => name === ACTIVE || name === RETIRING || name.startsWith(CLEANUP),
  );
  await verifyParentHandle(origin);
  if (names.length > 1) throw cacheError("storage", "ambiguous replacement evidence");
  return names[0];
}

/** @param {Parent} origin */
export async function discoverEvidence(origin) {
  const name = await evidenceNames(origin);
  if (name) return name;
  await syncParent(origin, "evidence-absence");
  if (await evidenceNames(origin)) throw cacheError("storage", "replacement evidence appeared during absence check");
  return null;
}

/** Publish directory-name chunks with no regular-file payload. @param {Parent} origin @param {object} value */
export async function publishIntent(origin, value) {
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement intent already exists");
  const stage = join(origin.path, `.cw-intent-stage-${randomBytes(16).toString("hex")}`);
  await mkdir(stage, { mode: 0o700 });
  const identity = await privateDirectory(stage);
  const encoded = Buffer.from(
    JSON.stringify({ ...value, originIdentity: origin.identity, unitIdentity: identity }),
    "utf8",
  ).toString("base64url");
  if (encoded.length > 12_000) throw cacheError("storage", "replacement intent is too large");
  await cacheBoundary(origin._hooks, "intent-publication", "after-stage-create", origin.path, identity);
  await verifyParentHandle(origin);
  await verifyDirectory(stage, identity);
  for (let i = 0; i < encoded.length; i += CHUNK) {
    const name = `.cw-intent-${String(i / CHUNK).padStart(3, "0")}-${encoded.slice(i, i + CHUNK)}`;
    await mkdir(join(stage, name), { mode: 0o700 });
  }
  await syncCacheDirectory(stage, identity);
  if (await evidenceNames(origin)) throw cacheError("storage", "replacement intent already exists");
  await rename(stage, join(origin.path, ACTIVE));
  await syncParent(origin, "intent-publication");
  await verifyDirectory(join(origin.path, ACTIVE), identity);
  return identity;
}

/** @param {string} unit */
export async function readIntent(unit) {
  const entries = await directoryNames(unit, 81);
  if (entries.some((name) => !INTENT.test(name) && !BINDING.test(name)))
    throw cacheError("storage", "malformed replacement intent");
  const chunks = entries.filter((name) => name.startsWith(".cw-intent-")).sort();
  if (!chunks.length) throw cacheError("storage", "replacement intent is empty");
  const encodedParts = [];
  for (let index = 0; index < chunks.length; index++) {
    const match = INTENT.exec(chunks[index]);
    if (!match || Number(match[1]) !== index) throw cacheError("storage", "malformed intent sequence");
    await privateDirectory(join(unit, chunks[index]));
    encodedParts.push(match[2]);
  }
  const encoded = encodedParts.join("");
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) throw new Error("noncanonical encoding");
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("shape");
    return value;
  } catch (error) {
    throw cacheError("storage", "corrupt replacement intent", error);
  }
}

/** @param {Parent} origin @param {string} name @param {Identity} identity @param {Owner} owner */
export async function retireIntent(origin, name, identity, owner) {
  if ((await evidenceNames(origin)) !== name) throw cacheError("storage", "replacement evidence changed");
  const retiring = join(origin.path, RETIRING);
  await verifyDirectory(join(origin.path, name), identity);
  if (name === ACTIVE) {
    await rename(join(origin.path, ACTIVE), retiring);
    await cacheBoundary(origin._hooks, "evidence-retirement", "after-retiring-rename", retiring, identity);
  }
  await syncParent(origin, "evidence-retirement");
  if ((await evidenceNames(origin)) !== RETIRING) throw cacheError("storage", "retiring replacement evidence changed");
  await verifyDirectory(retiring, identity);
  const cleanupName = `${CLEANUP}${owner.pid}.${owner.token}.${owner.identity.dev}.${owner.identity.ino}.${identity.dev}.${identity.ino}`;
  await rename(retiring, join(origin.path, cleanupName));
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-rename", cleanupName, identity);
  await finishCleanup(origin, cleanupName, identity);
}

/** @param {string} name */
export function cleanupEvidence(name) {
  if (!name.startsWith(CLEANUP)) return null;
  const match = CLEANUP_NAME.exec(name);
  const pid = Number(match?.[1]);
  if (match?.[0] !== name || !Number.isSafeInteger(pid) || pid < 1)
    throw cacheError("storage", "malformed replacement cleanup identity");
  return {
    owner: { pid, token: match[2], identity: { dev: match[3], ino: match[4] } },
    identity: { dev: match[5], ino: match[6] },
  };
}

/** @param {Parent} origin @param {string} name @param {Identity} identity */
export async function finishCleanup(origin, name, identity) {
  const cleanup = join(origin.path, name);
  await verifyDirectory(cleanup, identity);
  await syncParent(origin, "evidence-cleanup");
  if ((await evidenceNames(origin)) !== name) throw cacheError("storage", "replacement cleanup changed");
  await syncCacheDirectory(cleanup, identity);
  const entries = await directoryNames(cleanup, 81);
  for (const entry of entries) {
    if (!INTENT.test(entry) && !BINDING.test(entry)) throw cacheError("storage", "unknown replacement cleanup entry");
    await privateDirectory(join(cleanup, entry));
  }
  for (const entry of entries) {
    await verifyParentHandle(origin);
    await verifyDirectory(cleanup, identity);
    await rmdir(join(cleanup, entry));
    await cacheBoundary(origin._hooks, "evidence-retirement", "after-marker-unlink", entry, identity);
    await syncCacheDirectory(cleanup, identity);
  }
  await verifyDirectory(cleanup, identity);
  await rmdir(cleanup);
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-cleanup-unlink", cleanup, identity);
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement evidence remains after cleanup");
}

/** @param {Parent} origin @param {Identity} unitIdentity @param {Identity} identity */
export async function publishBinding(origin, unitIdentity, identity) {
  const active = join(origin.path, ACTIVE);
  await verifyParentHandle(origin);
  await verifyDirectory(active, unitIdentity);
  await mkdir(join(active, `.cw-binding-${identity.dev}-${identity.ino}`), { mode: 0o700 });
  await syncCacheDirectory(active, unitIdentity);
}

/** @param {string} unit */
export async function readBinding(unit) {
  const entries = await directoryNames(unit, 81);
  const bindings = entries.filter((name) => name.startsWith(".cw-binding-"));
  if (!bindings.length) return null;
  const match = BINDING.exec(bindings[0]);
  if (bindings.length !== 1 || !match) throw cacheError("storage", "malformed scratch binding");
  await privateDirectory(join(unit, bindings[0]));
  return { dev: match[1], ino: match[2] };
}

/** No scratch creation precedes intent publication. @param {Parent} origin */
export async function discardUnpublishedIntents(origin) {
  const entries = await directoryNames(origin.path, 4096);
  for (const stageName of entries.filter((name) => /^\.cw-intent-stage-[a-f0-9]{32}$/.test(name))) {
    const stage = join(origin.path, stageName);
    const identity = await privateDirectory(stage);
    const children = (await directoryNames(stage, 80)).sort();
    for (const [index, child] of children.entries()) {
      const match = INTENT.exec(child);
      if (!match || Number(match[1]) !== index) throw cacheError("storage", "malformed unpublished intent");
      await privateDirectory(join(stage, child));
    }
    for (const child of children.reverse()) {
      await rmdir(join(stage, child));
      await syncCacheDirectory(stage, identity);
    }
    await rmdir(stage);
    await syncParent(origin, "intent-stage");
  }
}
