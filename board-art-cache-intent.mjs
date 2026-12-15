import { randomBytes } from "node:crypto";
import { mkdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  syncCacheDirectory,
  syncParent,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import {
  existingDirectory,
  optionalDirectory,
  verifyDirectory,
  verifyDirectoryChain,
} from "./board-art-cache-root.mjs";

const CHUNK = 150;
const ACTIVE = "replacement-active";
const RETIRING = "replacement-retiring";
const CLEANUP = ".cw-replacement-cleanup.";
const STAGE = ".cw-intent-stage-";
const INTENT = /^\.cw-intent-(\d{3})-([A-Za-z0-9_-]{1,150})$/;
const BINDING = /^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/;
const EVIDENCE_ID =
  /^([1-9]\d*)\.([a-f0-9]{32})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/;
/** @typedef {import('./board-art-cache-fs.mjs').ParentHandle} Parent */
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {{pid:number,token:string,identity:Identity}} Owner */

/** @param {string} name */
export const scratchName = (name) => /^\.cw-scratch-[a-f0-9]{24}$/.exec(name)?.[0] === name;

/** @param {Owner} owner @param {Identity} unit */
const evidenceId = ({ pid, token, identity }, unit) =>
  `${pid}.${token}.${identity.dev}.${identity.ino}.${unit.dev}.${unit.ino}`;

/** @param {Parent} origin @param {boolean} [checkStages] */
async function evidenceNames(origin, checkStages = false) {
  await verifyParentHandle(origin);
  const entries = await directoryNames(origin.path, 4096);
  const names = entries.filter((name) => name === ACTIVE || name === RETIRING || name.startsWith(CLEANUP));
  await verifyParentHandle(origin);
  if (checkStages && entries.some((name) => name.startsWith(STAGE) && parseEvidenceId(name.slice(STAGE.length))))
    throw cacheError("storage", "unpublished replacement intent remains");
  if (names.length > 1) throw cacheError("storage", "ambiguous replacement evidence");
  return names[0];
}

/** @param {Parent} origin */
export async function discoverEvidence(origin) {
  const name = await evidenceNames(origin, true);
  if (name) return name;
  await syncParent(origin, "evidence-absence");
  if (await evidenceNames(origin, true))
    throw cacheError("storage", "replacement evidence appeared during absence check");
  return null;
}

/** Publish directory-name chunks with no regular-file payload. @param {Parent} origin @param {object} value @param {Owner} owner */
export async function publishIntent(origin, value, owner) {
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement intent already exists");
  const building = join(origin.path, `.cw-intent-building-${randomBytes(16).toString("hex")}`);
  await mkdir(building, { mode: 0o700 });
  const identity = await existingDirectory(building);
  const stage = join(origin.path, STAGE + evidenceId(owner, identity));
  await verifyParentHandle(origin);
  if (await optionalDirectory(stage)) throw cacheError("storage", "replacement intent stage destination is occupied");
  await verifyDirectory(building, identity);
  await rename(building, stage);
  await syncParent(origin, "intent-stage");
  const encoded = Buffer.from(
    JSON.stringify({ ...value, originIdentity: origin.identity, unitIdentity: identity }),
    "utf8",
  ).toString("base64url");
  if (encoded.length > 12_000) throw cacheError("storage", "replacement intent is too large");
  await cacheBoundary(origin._hooks, "intent-publication", "after-stage-create", stage, identity);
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
    await existingDirectory(join(unit, chunks[index]));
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
  const cleanupName = CLEANUP + evidenceId(owner, identity);
  await rename(retiring, join(origin.path, cleanupName));
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-rename", cleanupName, identity);
  await finishCleanup(origin, cleanupName, identity);
}

/** @param {string} name */
export function cleanupEvidence(name) {
  if (!name.startsWith(CLEANUP)) return null;
  const proof = parseEvidenceId(name.slice(CLEANUP.length));
  if (!proof) throw cacheError("storage", "malformed replacement cleanup identity");
  return proof;
}

/** @param {string} value */
function parseEvidenceId(value) {
  const match = EVIDENCE_ID.exec(value);
  const pid = Number(match?.[1]);
  if (match?.[0] !== value || !Number.isSafeInteger(pid)) return null;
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
  const markers = new Map();
  for (const entry of await directoryNames(cleanup, 81)) {
    if (!INTENT.test(entry) && !BINDING.test(entry)) throw cacheError("storage", "unknown replacement cleanup entry");
    markers.set(entry, await existingDirectory(join(cleanup, entry)));
  }
  for (const [entry, markerIdentity] of markers) {
    await verifyParentHandle(origin);
    await verifyDirectory(cleanup, identity);
    await verifyDirectory(join(cleanup, entry), markerIdentity);
    await rmdir(join(cleanup, entry));
    await cacheBoundary(origin._hooks, "evidence-retirement", "after-marker-unlink", entry, identity);
    await syncCacheDirectory(cleanup, identity);
  }
  await verifyParentHandle(origin);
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
  await existingDirectory(join(unit, bindings[0]));
  return { dev: match[1], ino: match[2] };
}

/** @param {Parent} origin @param {(owner:Owner)=>Promise<void>} authenticate */
export async function discardUnpublishedIntents(origin, authenticate) {
  await verifyParentHandle(origin);
  const entries = await directoryNames(origin.path, 4096);
  for (const stageName of entries.filter((name) => name.startsWith(STAGE))) {
    const proof = parseEvidenceId(stageName.slice(STAGE.length));
    if (!proof) continue;
    const stage = join(origin.path, stageName);
    const { identity, owner } = proof;
    await verifyDirectory(stage, identity);
    await authenticate(owner);
    await syncParent(origin, "intent-stage");
    await syncCacheDirectory(stage, identity);
    const children = (await directoryNames(stage, 80)).sort();
    const directories = new Map([[stage, identity]]);
    for (const [index, child] of children.entries()) {
      const match = INTENT.exec(child);
      if (match?.[0] !== child || Number(match[1]) !== index)
        throw cacheError("storage", "malformed unpublished intent");
      const path = join(stage, child);
      directories.set(path, await existingDirectory(path));
    }
    for (const [path] of [...directories].reverse()) {
      await verifyParentHandle(origin);
      await verifyDirectoryChain(path, directories);
      await rmdir(path);
      if (path !== stage) await syncCacheDirectory(stage, identity);
    }
    await syncParent(origin, "intent-stage");
  }
}
