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
  BINDING,
  createIdentityMarker,
  decodeStageIdentities,
  encodeStageIdentities,
  existingDirectory,
  INITIAL_INTENT_STAGE,
  INTENT,
  initialIntentStages,
  moveVerifiedDirectory,
  optionalDirectory,
  parseEvidenceId,
  readReplacementPhases,
  verifyDirectory,
} from "./board-art-cache-root.mjs";
import { sha256 } from "./board-art-contract.mjs";

const CHUNK = 150;
const ACTIVE = "replacement-active";
const RETIRING = "replacement-retiring";
const CLEANUP = ".cw-replacement-cleanup.";
const STAGE = ".cw-intent-stage-";
const BUILDING = ".cw-intent-building-";
const CLEANUP_PROOF = /^\.cw-p-([A-Za-z0-9_-]{22})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(.+)$/;
const CHECKPOINT = /^\.cw-(proof|bound)-([a-f0-9]{64})\.([A-Za-z0-9_-]{22})$/;
const MAX_UNIT_ENTRIES = 180;
/** @typedef {import('./board-art-cache-fs.mjs').ParentHandle} Parent */
/** @typedef {import('./board-art-cache-fs.mjs').Identity} Identity */
/** @typedef {{pid:number,token:string,identity:Identity}} Owner */
/** @typedef {Map<string,Identity>} Markers */
/** @param {string} name */
export const scratchName = (name) => /^\.cw-scratch-[a-f0-9]{24}$/.exec(name)?.[0] === name;
/** @param {Owner} owner @param {Identity} unit */
const evidenceId = ({ pid, token, identity }, unit) =>
  `${pid}.${token}.${identity.dev}.${identity.ino}.${unit.dev}.${unit.ino}`;
/** @param {Parent} origin @param {()=>void} [checkDeadline] */
export async function findInitialIntents(origin, checkDeadline) {
  const claims = join(origin.path, ".cw-claims");
  const identity = await existingDirectory(claims);
  return initialIntentStages(
    claims,
    async () => {
      checkDeadline?.();
      await syncCacheDirectory(claims, identity);
      checkDeadline?.();
    },
    (path, owner) => cacheBoundary(origin._hooks, "intent-discovery", "before-owner-read", path, owner),
  );
}
/** @typedef {{unit:string,identity:Identity,owner:Owner,phase:string}} Evidence */
/** @param {Parent} origin */
async function findEvidence(origin) {
  await verifyParentHandle(origin);
  const entries = await directoryNames(origin.path, 4096);
  const names = entries.filter((name) => name.startsWith(STAGE));
  if (
    names.length > 1 ||
    entries.some(
      (name) => name === ACTIVE || name === RETIRING || name.startsWith(CLEANUP) || name.startsWith(BUILDING),
    )
  )
    throw cacheError("storage", "ambiguous replacement evidence");
  if (!names.length) return null;
  const proof = parseEvidenceId(names[0].slice(STAGE.length));
  if (!proof) throw cacheError("storage", "malformed replacement evidence");
  const unit = join(origin.path, names[0]);
  await verifyDirectory(unit, proof.identity);
  const { phase } = await readReplacementPhases(unit, proof.identity, await directoryNames(unit, MAX_UNIT_ENTRIES));
  await verifyParentHandle(origin);
  return { unit, ...proof, phase };
}
/** @param {Parent} origin @param {()=>void} [checkDeadline] */
export async function discoverEvidence(origin, checkDeadline) {
  const evidence = await findEvidence(origin);
  if (evidence) return evidence;
  if ((await findInitialIntents(origin, checkDeadline)).length)
    throw cacheError("storage", "initial replacement intent remains");
  await syncParent(origin, "evidence-absence");
  if ((await findEvidence(origin)) || (await findInitialIntents(origin, checkDeadline)).length)
    throw cacheError("storage", "replacement evidence appeared during absence check");
  return null;
}
/** Publish directory-name chunks with no regular-file payload. @param {Parent} origin @param {object} value @param {Owner & {path:string}} owner */
export async function publishIntent(origin, value, owner) {
  if (await discoverEvidence(origin)) throw cacheError("storage", "replacement intent already exists");
  const initial = join(owner.path, INITIAL_INTENT_STAGE);
  await verifyDirectory(owner.path, owner.identity);
  await mkdir(initial, { mode: 0o700 });
  const identity = await existingDirectory(initial);
  await cacheBoundary(origin._hooks, "intent-publication", "before-initial-checkpoint", initial, identity);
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
    markers.set(name, await createMarker(stage, identity, name, origin));
  }
  await sealMarkers(stage, identity, markers, "proof");
  await verifyMarkers(stage, identity, markers);
  await publishPhase(origin, stage, identity, "", ACTIVE);
  await syncParent(origin, "intent-publication");
  return { identity, markers, unit: stage };
}

/** @param {Parent} origin @param {string} unit @param {string} phase @param {Identity} identity @param {Markers} markers @param {boolean} applied @param {()=>Promise<void>} verifyOutcome */
export async function retireIntent(origin, unit, phase, identity, markers, applied, verifyOutcome) {
  await verifyMarkers(unit, identity, markers);
  if (phase === ACTIVE) {
    await cacheBoundary(origin._hooks, "evidence-retirement", "before-retire", join(unit, RETIRING), identity);
    await verifyMarkers(unit, identity, markers);
    await publishPhase(origin, unit, identity, ACTIVE, RETIRING);
    await cacheBoundary(origin._hooks, "evidence-retirement", "after-retire", join(unit, RETIRING), identity);
  }
  await syncParent(origin, "evidence-retirement");
  await syncCacheDirectory(unit, identity);
  await verifyOutcome();
  const cleanup = CLEANUP + (applied ? "applied" : "unapplied");
  await cacheBoundary(origin._hooks, "evidence-retirement", "before-cleanup", join(unit, cleanup), identity);
  await verifyMarkers(unit, identity, markers);
  await publishPhase(origin, unit, identity, RETIRING, cleanup);
  await cacheBoundary(origin._hooks, "evidence-retirement", "after-cleanup", join(unit, cleanup), identity);
  await finishCleanup(origin, unit, cleanup, identity, async (original) => {
    if (markerDigest(markers) !== markerDigest(original)) throw cacheError("storage", "cleanup marker set changed");
    await verifyOutcome();
  });
}

/** @param {Parent} origin @param {string} unit @param {Identity} identity @param {string} from @param {string} to */
async function publishPhase(origin, unit, identity, from, to) {
  const evidence = await findEvidence(origin);
  if (evidence?.unit !== unit || evidence.phase !== from || !sameIdentity(evidence.identity, identity))
    throw cacheError("storage", "replacement phase changed before publication");
  const { pending } = await readReplacementPhases(unit, identity, await directoryNames(unit, MAX_UNIT_ENTRIES));
  const slot = join(unit, to);
  if (!pending.has(to)) {
    await mkdir(join(unit, `.cw-begin.${to}`), { mode: 0o700 });
    await syncCacheDirectory(unit, identity);
    await mkdir(slot, { mode: 0o700 });
  } else if (!(await optionalDirectory(slot))) await mkdir(slot, { mode: 0o700 });
  const marker = await existingDirectory(slot);
  await directoryNames(slot, 0);
  await verifyDirectory(unit, identity);
  await verifyDirectory(slot, marker);
  await mkdir(join(unit, `.cw-phase.${to}.${encodeStageIdentities([marker])}`), { mode: 0o700 });
  await syncCacheDirectory(unit, identity);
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
async function scanCleanup(unit, identity, unpublished = false) {
  /** @type {Markers} */
  const markers = new Map();
  const proofs = new Map();
  const seals = new Map();
  await verifyDirectory(unit, identity);
  const entries = await directoryNames(unit, MAX_UNIT_ENTRIES);
  const { known } = await readReplacementPhases(unit, identity, entries);
  const building = new Map();
  for (const entry of entries) {
    if (known.has(entry)) continue;
    const path = join(unit, entry);
    const observed = await existingDirectory(path);
    if ((await directoryNames(path, 1)).length) throw cacheError("storage", "nonempty replacement marker");
    const seal = CHECKPOINT.exec(entry);
    if (seal?.[0] === entry) {
      if (seals.has(seal[1])) throw cacheError("storage", "multiple replacement checkpoints");
      seals.set(seal[1], { path, observed: markerIdentity(seal[3], observed), digest: seal[2] });
    } else if (unpublished && [".cw-payload-building", ".cw-marker-building"].includes(entry)) {
      building.set(entry, observed);
    } else if (isPayloadMarker(entry)) {
      markers.set(entry, observed);
    } else {
      const proof = cleanupProof(entry);
      if (!proof || proofs.has(proof.marker)) throw cacheError("storage", "invalid replacement cleanup proof");
      proofs.set(proof.marker, { ...proof, path, observed: markerIdentity(proof.ownId, observed) });
    }
  }
  await verifyDirectory(unit, identity);
  return { markers, proofs, seals, building, known };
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

/** @param {string} unit @param {Identity} identity @param {string} entry @param {Parent} [origin] */
async function createMarker(unit, identity, entry, origin) {
  await verifyDirectory(unit, identity);
  const path = join(unit, ".cw-payload-building");
  await mkdir(path, { mode: 0o700 });
  const marker = await existingDirectory(path);
  await cacheBoundary(origin?._hooks, "intent-publication", "before-chunk-proof", path, marker);
  await verifyDirectory(path, marker);
  await createIdentityMarker(unit, identity, ".cw-p-", `.${marker.dev}.${marker.ino}.${entry}`, (path, marker) =>
    cacheBoundary(origin?._hooks, "intent-publication", "during-chunk-proof", path, marker),
  );
  await syncCacheDirectory(unit, identity);
  await cacheBoundary(origin?._hooks, "intent-publication", "after-chunk-proof", path, marker);
  await moveVerifiedDirectory(
    path,
    join(unit, entry),
    new Map([
      [unit, identity],
      [path, marker],
    ]),
  );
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

/** @param {Parent} origin @param {string} cleanup @param {string} phase @param {Identity} identity @param {(original:Markers)=>Promise<void>} [verifyOutcome] */
export async function finishCleanup(origin, cleanup, phase, identity, verifyOutcome) {
  await verifyDirectory(cleanup, identity);
  await syncParent(origin, "evidence-cleanup");
  if ((await findEvidence(origin))?.phase !== phase) throw cacheError("storage", "replacement cleanup changed");
  await syncCacheDirectory(cleanup, identity);
  let entries = await scanCleanup(cleanup, identity);
  if (!phase.endsWith(".done")) {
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
    await publishPhase(origin, cleanup, identity, phase, `${CLEANUP}done`);
    await syncParent(origin, "evidence-cleanup");
    entries = await scanCleanup(cleanup, identity);
  }
  if (entries.markers.size) throw cacheError("storage", "replacement payload remains after cleanup");
  for (const { path, observed } of [...entries.proofs.values(), ...entries.seals.values()]) {
    await removeMarker(origin, cleanup, identity, path, observed);
    await syncCacheDirectory(cleanup, identity);
  }
  // Keep done until all earlier phases and proofs have durably retired.
  for (const [name, marker] of [...entries.known].sort(
    ([a], [b]) =>
      Number(a.startsWith(".cw-phase..cw-replacement-cleanup.done.")) -
      Number(b.startsWith(".cw-phase..cw-replacement-cleanup.done.")),
  )) {
    await removeMarker(origin, cleanup, identity, join(cleanup, name), marker);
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

/** @param {Parent} origin @param {string} active @param {Identity} unitIdentity @param {Identity} identity @param {Markers} markers */
export async function publishBinding(origin, active, unitIdentity, identity, markers) {
  await verifyParentHandle(origin);
  await verifyMarkers(active, unitIdentity, markers);
  const name = `.cw-binding-${identity.dev}-${identity.ino}`;
  const marker = await createMarker(active, unitIdentity, name);
  await sealMarkers(active, unitIdentity, new Map([[name, marker]]), "bound");
  markers.set(name, marker);
}
/** @param {Parent} origin @param {Evidence} evidence */
export async function discardUnpublishedIntent(origin, { unit, identity }) {
  await syncParent(origin, "intent-stage");
  await syncCacheDirectory(unit, identity);
  const { markers, proofs, seals, building, known } = await scanCleanup(unit, identity, true);
  if (
    [...known.keys()].some((name) => ![ACTIVE, `.cw-begin.${ACTIVE}`].includes(name)) ||
    seals.has("bound") ||
    [...proofs.keys(), ...markers.keys()].some((entry) => !INTENT.test(entry))
  )
    throw cacheError("storage", "malformed unpublished intent");
  if (markers.size && seals.has("proof")) sealedMarkers({ markers, proofs, seals, building, known }, true);
  const pending = building.get(".cw-payload-building");
  const unattached = [...proofs.values()].filter(({ marker }) => !markers.has(marker));
  if (pending && unattached.length && !unattached.some(({ identity }) => sameIdentity(identity, pending)))
    throw cacheError("storage", "unpublished building marker changed");
  for (const [entry, marker] of markers)
    if (!sameIdentity(marker, proofs.get(entry)?.identity)) throw cacheError("storage", "unproved intent marker");
  for (const [entry, marker] of [...building, ...markers, ...known]) {
    await removeMarker(origin, unit, identity, join(unit, entry), marker);
    await syncCacheDirectory(unit, identity);
  }
  for (const { path, observed } of [...proofs.values(), ...seals.values()]) {
    await removeMarker(origin, unit, identity, path, observed);
    await syncCacheDirectory(unit, identity);
  }
  await verifyParentHandle(origin);
  await verifyDirectory(unit, identity);
  await rmdir(unit);
  await syncParent(origin, "intent-stage");
}
