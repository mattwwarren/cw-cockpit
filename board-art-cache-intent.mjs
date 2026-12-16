import { mkdir, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  cacheBoundary,
  cacheError,
  directoryNames,
  sameIdentity,
  syncCacheDirectory,
  syncParent,
  verifyParentHandle,
} from "./board-art-cache-fs.mjs";
import {
  createIdentityMarker,
  decodeStageIdentities,
  existingDirectory,
  INITIAL_INTENT_STAGE,
  initialIntentStages,
  moveReplacementDirectory,
  moveVerifiedDirectory,
  verifyDirectory,
} from "./board-art-cache-root.mjs";
import { sha256 } from "./board-art-contract.mjs";

const CHUNK = 150;
const ACTIVE = "replacement-active";
const RETIRING = "replacement-retiring";
const CLEANUP = ".cw-replacement-cleanup.";
const STAGE = ".cw-intent-stage-";
const BUILDING = ".cw-intent-building-";
const INTENT = /^\.cw-intent-(\d{3})-([A-Za-z0-9_-]{1,150})$/;
const BINDING = /^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/;
const CLEANUP_PROOF = /^\.cw-p-([A-Za-z0-9_-]{22})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(.+)$/;
const CHECKPOINT = /^\.cw-(proof|bound)-([a-f0-9]{64})\.([A-Za-z0-9_-]{22})$/;
const MAX_UNIT_ENTRIES = 164;
const EVIDENCE_ID =
  /^([1-9]\d*)\.([a-f0-9]{32})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/;
/** @typedef {import('./board-art-cache-fs.mjs').ParentHandle} Parent */
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {{pid:number,token:string,identity:Identity}} Owner */
/** @typedef {Map<string,Identity>} Markers */
/** @param {string} name */
export const scratchName = (name) => /^\.cw-scratch-[a-f0-9]{24}$/.exec(name)?.[0] === name;
/** @param {Owner} owner @param {Identity} unit */
const evidenceId = ({ pid, token, identity }, unit) =>
  `${pid}.${token}.${identity.dev}.${identity.ino}.${unit.dev}.${unit.ino}`;
/** @param {Parent} origin @param {string} [ownStage] */
async function evidenceNames(origin, ownStage) {
  await verifyParentHandle(origin);
  const entries = await directoryNames(origin.path, 4096);
  const names = entries.filter((name) => name === ACTIVE || name === RETIRING || name.startsWith(CLEANUP));
  const initial = await initialIntentStages(join(origin.path, ".cw-claims"));
  await verifyParentHandle(origin);
  if (
    entries.some((name) => name !== ownStage && (name.startsWith(STAGE) || name.startsWith(BUILDING))) ||
    initial.length
  )
    throw cacheError("storage", "unpublished replacement intent remains");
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
/** Publish directory-name chunks with no regular-file payload. @param {Parent} origin @param {object} value @param {Owner & {path:string}} owner */
export async function publishIntent(origin, value, owner) {
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement intent already exists");
  const initial = join(owner.path, INITIAL_INTENT_STAGE);
  await verifyDirectory(owner.path, owner.identity);
  await mkdir(initial, { mode: 0o700 });
  const identity = await existingDirectory(initial);
  const id = evidenceId(owner, identity);
  const building = `${initial}.${id}`;
  await moveVerifiedDirectory(
    initial,
    building,
    new Map([
      [owner.path, owner.identity],
      [initial, identity],
    ]),
  );
  await syncCacheDirectory(owner.path, owner.identity);
  await cacheBoundary(origin._hooks, "intent-publication", "after-initial-create", building, identity);
  const stageName = STAGE + id;
  const stage = join(origin.path, stageName);
  await verifyParentHandle(origin);
  await moveVerifiedDirectory(
    building,
    stage,
    new Map([
      [origin.path, origin.identity],
      [owner.path, owner.identity],
      [building, identity],
    ]),
  );
  await syncCacheDirectory(owner.path, owner.identity);
  await syncParent(origin, "intent-stage");
  const encoded = Buffer.from(
    JSON.stringify({ ...value, originIdentity: origin.identity, unitIdentity: identity }),
    "utf8",
  ).toString("base64url");
  if (encoded.length > 12_000) throw cacheError("storage", "replacement intent is too large");
  await cacheBoundary(origin._hooks, "intent-publication", "after-stage-create", stage, identity);
  await verifyParentHandle(origin);
  await verifyDirectory(stage, identity);
  const markers = new Map();
  for (let i = 0; i < encoded.length; i += CHUNK) {
    const name = `.cw-intent-${String(i / CHUNK).padStart(3, "0")}-${encoded.slice(i, i + CHUNK)}`;
    markers.set(name, await createMarker(stage, identity, name));
  }
  await sealMarkers(stage, identity, markers, "proof");
  if (await evidenceNames(origin, stageName)) throw cacheError("storage", "replacement intent already exists");
  await verifyMarkers(stage, identity, markers);
  await moveReplacementDirectory(stage, join(origin.path, ACTIVE), origin.identity, identity);
  await syncParent(origin, "intent-publication");
  await verifyDirectory(join(origin.path, ACTIVE), identity);
  return { identity, markers };
}

/** @param {string} unit @param {Markers} [markers] */
export async function readIntent(unit, markers) {
  const entries = [...(markers ?? (await readMarkers(unit, await existingDirectory(unit)))).keys()];
  const chunks = entries.filter((name) => name.startsWith(".cw-intent-")).sort();
  if (!chunks.length || chunks.length > 80) throw cacheError("storage", "replacement intent chunk count is invalid");
  const encodedParts = [];
  for (let index = 0; index < chunks.length; index++) {
    const match = INTENT.exec(chunks[index]);
    if (!match || Number(match[1]) !== index) throw cacheError("storage", "malformed intent sequence");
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

/** @param {Parent} origin @param {string} name @param {Identity} identity @param {Owner} owner @param {Markers} markers @param {boolean} applied @param {()=>Promise<void>} verifyOutcome */
export async function retireIntent(origin, name, identity, owner, markers, applied, verifyOutcome) {
  if ((await evidenceNames(origin)) !== name) throw cacheError("storage", "replacement evidence changed");
  const retiring = join(origin.path, RETIRING);
  await verifyMarkers(join(origin.path, name), identity, markers);
  if (name === ACTIVE) {
    await cacheBoundary(origin._hooks, "evidence-retirement", "before-retiring-rename", retiring, identity);
    await verifyParentHandle(origin);
    await verifyMarkers(join(origin.path, ACTIVE), identity, markers);
    await moveReplacementDirectory(join(origin.path, ACTIVE), retiring, origin.identity, identity);
    await cacheBoundary(origin._hooks, "evidence-retirement", "after-retiring-rename", retiring, identity);
  }
  await syncParent(origin, "evidence-retirement");
  await verifyOutcome();
  if ((await evidenceNames(origin)) !== RETIRING) throw cacheError("storage", "retiring replacement evidence changed");
  const cleanupName = CLEANUP + evidenceId(owner, identity) + (applied ? ".applied" : ".unapplied");
  const cleanup = join(origin.path, cleanupName);
  await cacheBoundary(origin._hooks, "evidence-retirement", "before-cleanup-rename", cleanup, identity);
  await verifyParentHandle(origin);
  await verifyMarkers(retiring, identity, markers);
  await moveReplacementDirectory(retiring, cleanup, origin.identity, identity);
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-rename", cleanupName, identity);
  await finishCleanup(origin, cleanupName, identity, async (original) => {
    if (markerDigest(markers) !== markerDigest(original)) throw cacheError("storage", "cleanup marker set changed");
    await verifyOutcome();
  });
}

/** @param {string} name */
export function cleanupEvidence(name) {
  if (!name.startsWith(CLEANUP)) return null;
  const mode = name.slice(name.lastIndexOf(".") + 1);
  const proof = parseEvidenceId(name.slice(CLEANUP.length, -(mode.length + 1)));
  if (!proof || !["applied", "unapplied", "done"].includes(mode))
    throw cacheError("storage", "malformed replacement cleanup identity");
  return { ...proof, mode };
}

/** @param {string} value */
export function parseEvidenceId(value) {
  const match = EVIDENCE_ID.exec(value);
  const pid = Number(match?.[1]);
  if (match?.[0] !== value || !Number.isSafeInteger(pid)) return null;
  return {
    owner: { pid, token: match[2], identity: { dev: match[3], ino: match[4] } },
    identity: { dev: match[5], ino: match[6] },
  };
}

/** @param {string} entry */
function isPayloadMarker(entry) {
  return INTENT.exec(entry)?.[0] === entry || BINDING.exec(entry)?.[0] === entry;
}

/** @param {string} entry */
function cleanupProof(entry) {
  const match = CLEANUP_PROOF.exec(entry);
  if (match?.[0] !== entry || !isPayloadMarker(match[4])) return null;
  return { marker: match[4], identity: { dev: match[2], ino: match[3] }, ownId: match[1] };
}

/** @param {string} unit @param {Identity} identity */
async function scanCleanup(unit, identity) {
  /** @type {Markers} */
  const markers = new Map();
  const proofs = new Map();
  const seals = new Map();
  await verifyDirectory(unit, identity);
  for (const entry of await directoryNames(unit, MAX_UNIT_ENTRIES)) {
    const path = join(unit, entry);
    const observed = await existingDirectory(path);
    if ((await directoryNames(path, 1)).length) throw cacheError("storage", "nonempty replacement marker");
    const seal = CHECKPOINT.exec(entry);
    if (seal?.[0] === entry) {
      if (seals.has(seal[1])) throw cacheError("storage", "multiple replacement checkpoints");
      seals.set(seal[1], { path, observed: markerIdentity(seal[3], observed), digest: seal[2] });
    } else if (isPayloadMarker(entry)) {
      markers.set(entry, observed);
    } else {
      const proof = cleanupProof(entry);
      if (!proof || proofs.has(proof.marker)) throw cacheError("storage", "invalid replacement cleanup proof");
      proofs.set(proof.marker, { ...proof, path, observed: markerIdentity(proof.ownId, observed) });
    }
  }
  await verifyDirectory(unit, identity);
  return { markers, proofs, seals };
}

/** @param {string} encoded @param {Identity} observed */
function markerIdentity(encoded, observed) {
  const [expected] = decodeStageIdentities(encoded);
  if (!sameIdentity(expected, observed)) throw cacheError("storage", "replacement proof directory changed");
  return expected;
}

/** @param {Markers} markers */
const markerDigest = (markers) =>
  sha256(Buffer.from(JSON.stringify([...markers.keys()].sort().map((name) => [name, markers.get(name)]))));

/** @param {string} unit @param {Identity} identity @param {string} entry */
async function createMarker(unit, identity, entry) {
  await verifyDirectory(unit, identity);
  const path = join(unit, entry);
  await mkdir(path, { mode: 0o700 });
  const marker = await existingDirectory(path);
  await verifyDirectory(unit, identity);
  await createIdentityMarker(unit, identity, ".cw-p-", `.${marker.dev}.${marker.ino}.${entry}`);
  return marker;
}

/** @param {string} unit @param {Identity} identity @param {Markers} markers @param {"proof"|"bound"} kind */
async function sealMarkers(unit, identity, markers, kind) {
  await createIdentityMarker(unit, identity, `.cw-${kind}-${markerDigest(markers)}.`);
  await syncCacheDirectory(unit, identity);
}

/** @param {Awaited<ReturnType<typeof scanCleanup>>} entries @param {boolean} partial */
function sealedMarkers({ markers, proofs, seals }, partial) {
  const original = new Map([...proofs].map(([entry, proof]) => [entry, proof.identity]));
  const intent = new Map([...original].filter(([entry]) => INTENT.test(entry)));
  const bound = new Map([...original].filter(([entry]) => BINDING.test(entry)));
  if (
    !intent.size ||
    seals.get("proof")?.digest !== markerDigest(intent) ||
    bound.size > 1 ||
    seals.get("bound")?.digest !== (bound.size ? markerDigest(bound) : undefined) ||
    (!partial && markers.size !== original.size)
  )
    throw cacheError("storage", "replacement marker set changed");
  for (const [entry, marker] of markers)
    if (!sameIdentity(marker, original.get(entry))) throw cacheError("storage", "replacement marker identity changed");
  return original;
}

/** @param {string} unit @param {Identity} identity */
export async function readMarkers(unit, identity) {
  return sealedMarkers(await scanCleanup(unit, identity), false);
}

/** @param {string} unit @param {Identity} identity @param {Markers} expected */
export async function verifyMarkers(unit, identity, expected) {
  if (markerDigest(await readMarkers(unit, identity)) !== markerDigest(expected))
    throw cacheError("storage", "replacement marker set changed");
}

/** @param {Parent} origin @param {string} name @param {Identity} identity @param {(original:Markers)=>Promise<void>} [verifyOutcome] */
export async function finishCleanup(origin, name, identity, verifyOutcome) {
  let cleanup = join(origin.path, name);
  await verifyDirectory(cleanup, identity);
  await syncParent(origin, "evidence-cleanup");
  if ((await evidenceNames(origin)) !== name) throw cacheError("storage", "replacement cleanup changed");
  await syncCacheDirectory(cleanup, identity);
  let entries = await scanCleanup(cleanup, identity);
  if (!name.endsWith(".done")) {
    const original = sealedMarkers(entries, true);
    if (!verifyOutcome) throw cacheError("storage", "replacement cleanup outcome is unverified");
    await verifyOutcome(original);
    entries = await scanCleanup(cleanup, identity);
    if (markerDigest(sealedMarkers(entries, true)) !== markerDigest(original))
      throw cacheError("storage", "replacement cleanup marker set changed");
    for (const [entry, marker] of entries.markers) {
      await removeMarker(origin, cleanup, identity, join(cleanup, entry), marker);
      await cacheBoundary(origin._hooks, "evidence-retirement", "after-marker-unlink", entry, identity);
      await syncCacheDirectory(cleanup, identity);
    }
    await verifyOutcome(original);
    entries = await scanCleanup(cleanup, identity);
    if (entries.markers.size || markerDigest(sealedMarkers(entries, true)) !== markerDigest(original))
      throw cacheError("storage", "replacement cleanup marker changed");
    // The original proof still covers the outcome until payload removal is durable.
    const done = join(origin.path, name.replace(/\.(?:applied|unapplied)$/, ".done"));
    await moveReplacementDirectory(cleanup, done, origin.identity, identity);
    cleanup = done;
    await syncParent(origin, "evidence-cleanup");
    if ((await evidenceNames(origin)) !== done.slice(origin.path.length + 1))
      throw cacheError("storage", "replacement proof cleanup changed");
    entries = await scanCleanup(cleanup, identity);
  }
  if (entries.markers.size) throw cacheError("storage", "replacement payload remains after cleanup");
  for (const { path, observed } of [...entries.proofs.values(), ...entries.seals.values()]) {
    await removeMarker(origin, cleanup, identity, path, observed);
    await syncCacheDirectory(cleanup, identity);
  }
  await verifyParentHandle(origin);
  await verifyDirectory(cleanup, identity);
  await rmdir(cleanup);
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-cleanup-unlink", cleanup, identity);
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement evidence remains after cleanup");
}

/** @param {Parent} origin @param {string} unit @param {Identity} identity @param {string} path @param {Identity} marker */
async function removeMarker(origin, unit, identity, path, marker) {
  await verifyParentHandle(origin);
  await verifyDirectory(unit, identity);
  await verifyDirectory(path, marker);
  await rmdir(path);
}

/** @param {Parent} origin @param {Identity} unitIdentity @param {Identity} identity @param {Markers} markers */
export async function publishBinding(origin, unitIdentity, identity, markers) {
  const active = join(origin.path, ACTIVE);
  await verifyParentHandle(origin);
  await verifyMarkers(active, unitIdentity, markers);
  const name = `.cw-binding-${identity.dev}-${identity.ino}`;
  const marker = await createMarker(active, unitIdentity, name);
  await sealMarkers(active, unitIdentity, new Map([[name, marker]]), "bound");
  markers.set(name, marker);
}

/** @param {Markers} markers */
export function readBinding(markers) {
  const bindings = [...markers.keys()].filter((name) => name.startsWith(".cw-binding-"));
  if (!bindings.length) return null;
  const match = BINDING.exec(bindings[0]);
  if (bindings.length !== 1 || !match) throw cacheError("storage", "malformed scratch binding");
  return { dev: match[1], ino: match[2] };
}

/** @param {Parent} origin @param {(owner:Owner)=>Promise<void>} authenticate */
export async function discardUnpublishedIntents(origin, authenticate) {
  await verifyParentHandle(origin);
  const entries = await directoryNames(origin.path, 4096);
  if (entries.some((name) => name.startsWith(BUILDING)))
    throw cacheError("storage", "unowned replacement intent building directory");
  for (const stageName of entries.filter((name) => name.startsWith(STAGE))) {
    const proof = parseEvidenceId(stageName.slice(STAGE.length));
    if (!proof) throw cacheError("storage", "malformed unpublished replacement intent");
    const stage = join(origin.path, stageName);
    const { identity, owner } = proof;
    await verifyDirectory(stage, identity);
    await authenticate(owner);
    await syncParent(origin, "intent-stage");
    await syncCacheDirectory(stage, identity);
    const { markers, proofs, seals } = await scanCleanup(stage, identity);
    if (seals.has("bound") || [...proofs.keys(), ...markers.keys()].some((entry) => !INTENT.test(entry)))
      throw cacheError("storage", "malformed unpublished intent");
    if (markers.size && seals.has("proof")) sealedMarkers({ markers, proofs, seals }, true);
    for (const [entry, marker] of markers)
      if (!sameIdentity(marker, proofs.get(entry)?.identity))
        throw cacheError("storage", "unproved unpublished intent marker");
    for (const [entry, marker] of markers) {
      await removeMarker(origin, stage, identity, join(stage, entry), marker);
      await syncCacheDirectory(stage, identity);
    }
    for (const { path, observed } of [...proofs.values(), ...seals.values()]) {
      await removeMarker(origin, stage, identity, path, observed);
      await syncCacheDirectory(stage, identity);
    }
    await verifyParentHandle(origin);
    await verifyDirectory(stage, identity);
    await rmdir(stage);
    await syncParent(origin, "intent-stage");
  }
}
