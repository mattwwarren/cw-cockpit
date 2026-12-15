import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { cacheError } from "./board-art-cache-fs.mjs";
import { errCode } from "./errors.mjs";

const CHUNK = 150;

/** Publish bounded JSON as directory-name chunks; no coordination file payload is created. @param {string} root @param {object} value */
export async function publishIntent(
  root,
  value,
  /** @type {{onBoundary?:(event:any)=>Promise<void>|void}|undefined} */ hooks,
) {
  const encoded = Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
  if (encoded.length > 12_000) throw cacheError("storage", "replacement intent is too large");
  const nonce = randomBytes(16).toString("hex");
  const stage = join(root, `.cw-intent-stage-${nonce}`);
  await mkdir(stage, { mode: 0o700 });
  try {
    const stagedStat = await lstat(stage, { bigint: true });
    await hooks?.onBoundary?.({
      phase: "intent-publication",
      boundary: "after-stage-create",
      target: root,
      path: stage,
      identity: { dev: stagedStat.dev.toString(), ino: stagedStat.ino.toString() },
      occurrence: 1,
    });
    for (let i = 0; i < encoded.length; i += CHUNK) {
      const name = `.cw-intent-${String(i / CHUNK).padStart(3, "0")}-${encoded.slice(i, i + CHUNK)}`;
      await mkdir(join(stage, name), { mode: 0o700 });
    }
    const stageHandle = await open(stage, "r");
    try {
      await stageHandle.sync();
    } finally {
      await stageHandle.close();
    }
    const handle = await open(root, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await lstat(join(root, "replacement-active"));
      throw cacheError("storage", "replacement intent already exists");
    } catch (error) {
      if (errCode(error) !== "ENOENT") throw error;
    }
    await rename(stage, join(root, "replacement-active"));
    const parent = await open(root, "r");
    try {
      await parent.sync();
    } finally {
      await parent.close();
    }
  } catch (error) {
    await rmdir(stage).catch(() => {});
    throw cacheError("storage", "replacement intent publication failed", error);
  }
}

/** @param {string} root */
export async function readIntent(root) {
  let entries;
  try {
    entries = await readdir(join(root, "replacement-active"));
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw cacheError("storage", "cannot inspect replacement intent", error);
  }
  if (
    entries.length > 101 ||
    entries.some(
      (name) =>
        !/^\.cw-intent-\d{3}-[A-Za-z0-9_-]{1,150}$/.test(name) &&
        !/^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/.test(name),
    )
  )
    throw cacheError("storage", "malformed replacement intent");
  const chunks = entries.filter((name) => name.startsWith(".cw-intent-")).sort();
  if (!chunks.length) throw cacheError("storage", "replacement intent is empty");
  const encodedParts = [];
  for (let index = 0; index < chunks.length; index++) {
    const name = chunks[index];
    const match = /^\.cw-intent-(\d{3})-(.+)$/.exec(name);
    if (!match || Number(match[1]) !== index) throw cacheError("storage", "malformed intent sequence");
    const stat = await lstat(join(root, "replacement-active", name));
    if (!stat.isDirectory() || stat.isSymbolicLink() || (Number(stat.mode) & 0o777) !== 0o700)
      throw cacheError("storage", "invalid intent marker");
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

/** Retire only recognized marker directories. @param {string} root */
export async function retireIntent(root, /** @type {{onBoundary?:(event:any)=>Promise<void>|void}|undefined} */ hooks) {
  const active = join(root, "replacement-active");
  const intent = await readIntent(root);
  if (!intent || !Number.isSafeInteger(intent.pid) || !/^[a-f0-9]{32}$/.test(intent.token))
    throw cacheError("storage", "cannot bind replacement cleanup identity");
  const stat = await lstat(active, { bigint: true });
  const identity = { dev: stat.dev.toString(), ino: stat.ino.toString() };
  if (!stat.isDirectory() || stat.isSymbolicLink() || (Number(stat.mode) & 0o777) !== 0o700)
    throw cacheError("storage", "replacement evidence identity changed");
  const cleanupName = `.cw-replacement-cleanup.${intent.pid}.${intent.token}.${intent.claimIdentity.dev}.${intent.claimIdentity.ino}.${identity.dev}.${identity.ino}`;
  const cleanup = join(root, cleanupName);
  await rename(active, cleanup);
  await hooks?.onBoundary?.({
    phase: "evidence-retirement",
    boundary: "after-rename",
    target: cleanupName,
    identity,
    occurrence: 1,
  });
  const rootHandle = await open(root, "r");
  try {
    await rootHandle.sync();
  } finally {
    await rootHandle.close();
  }
  await finishCleanup(root, cleanupName, hooks);
}

/** Finish an identity-bound evidence unit after its target state was settled. @param {string} root @param {string} name @param {any} [hooks] */
async function finishCleanup(root, name, hooks) {
  const match =
    /^\.cw-replacement-cleanup\.(\d+)\.([a-f0-9]{32})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})\.(0|[1-9]\d{0,39})$/.exec(
      name,
    );
  if (!match) throw cacheError("storage", "malformed replacement cleanup identity");
  const cleanup = join(root, name);
  const expected = { dev: match[5], ino: match[6] };
  const verify = async () => {
    const stat = await lstat(cleanup, { bigint: true });
    if (
      !stat.isDirectory() ||
      stat.isSymbolicLink() ||
      (Number(stat.mode) & 0o777) !== 0o700 ||
      stat.dev.toString() !== expected.dev ||
      stat.ino.toString() !== expected.ino
    )
      throw cacheError("storage", "replacement cleanup identity changed");
  };
  const rootHandle = await open(root, "r");
  try {
    await rootHandle.sync();
  } finally {
    await rootHandle.close();
  }
  const names = await readdir(root);
  if (
    names.filter((entry) => entry.startsWith(".cw-replacement-cleanup.")).length !== 1 ||
    !names.includes(name) ||
    names.includes("replacement-active") ||
    names.includes("replacement-retiring")
  )
    throw cacheError("storage", "ambiguous replacement cleanup state");
  await verify();
  const initialCleanup = await open(cleanup, "r");
  try {
    await initialCleanup.sync();
  } finally {
    await initialCleanup.close();
  }
  for (const entry of await readdir(cleanup)) {
    if (
      !/^\.cw-intent-\d{3}-[A-Za-z0-9_-]{1,150}$/.test(entry) &&
      !/^\.cw-binding-(0|[1-9]\d{0,39})-(0|[1-9]\d{0,39})$/.test(entry)
    )
      throw cacheError("storage", "unknown replacement cleanup entry");
    const child = join(cleanup, entry);
    const childStat = await lstat(child, { bigint: true });
    if (!childStat.isDirectory() || childStat.isSymbolicLink() || (Number(childStat.mode) & 0o777) !== 0o700)
      throw cacheError("storage", "invalid replacement cleanup entry");
    await rmdir(child);
    await verify();
    await hooks?.onBoundary?.({
      phase: "evidence-retirement",
      boundary: "after-marker-unlink",
      target: entry,
      identity: expected,
      occurrence: 1,
    });
    const cleanupHandle = await open(cleanup, "r");
    try {
      await cleanupHandle.sync();
    } finally {
      await cleanupHandle.close();
    }
  }
  await verify();
  await rmdir(cleanup);
  const finalRoot = await open(root, "r");
  try {
    await finalRoot.sync();
  } finally {
    await finalRoot.close();
  }
  try {
    await lstat(cleanup);
    throw cacheError("storage", "replacement cleanup remains after retirement");
  } catch (error) {
    if (errCode(error) !== "ENOENT") throw error;
  }
}

/** Bind an exclusively created scratch entry before any payload is written. @param {string} root @param {{dev:string,ino:string}} identity */
export async function publishBinding(root, identity) {
  const active = join(root, "replacement-active");
  await mkdir(join(active, `.cw-binding-${identity.dev}-${identity.ino}`), { mode: 0o700 });
  const parent = await open(active, "r");
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}

/** @param {string} root */
export async function readBinding(root) {
  let entries;
  try {
    entries = await readdir(join(root, "replacement-active"));
  } catch (error) {
    if (errCode(error) === "ENOENT") return null;
    throw cacheError("storage", "cannot inspect scratch binding", error);
  }
  const bindings = entries.filter((name) => name.startsWith(".cw-binding-"));
  if (!bindings.length) return null;
  if (bindings.length !== 1) throw cacheError("storage", "ambiguous scratch binding");
  const match = /^\.cw-binding-(\d+)-(\d+)$/.exec(bindings[0]);
  if (!match || !/^(0|[1-9]\d{0,39})$/.test(match[1]) || !/^(0|[1-9]\d{0,39})$/.test(match[2]))
    throw cacheError("storage", "malformed scratch binding");
  const stat = await lstat(join(root, "replacement-active", bindings[0]));
  if (!stat.isDirectory() || stat.isSymbolicLink() || (Number(stat.mode) & 0o777) !== 0o700)
    throw cacheError("storage", "invalid binding marker");
  return { dev: match[1], ino: match[2] };
}

/** Remove only complete, unpublished directory markers; no target or scratch mutation precedes publication. @param {string} root */
export async function discardUnpublishedIntents(root) {
  let entries = await readdir(root);
  const cleanupNames = entries.filter((name) => name.startsWith(".cw-replacement-cleanup."));
  if (
    entries.includes("replacement-retiring") ||
    cleanupNames.length > 1 ||
    (cleanupNames.length && entries.includes("replacement-active"))
  )
    throw cacheError("storage", "ambiguous replacement cleanup state");
  if (cleanupNames.length) {
    await finishCleanup(root, cleanupNames[0]);
    entries = await readdir(root);
  }
  for (const stageName of entries.filter((name) => /^\.cw-intent-stage-[a-f0-9]{32}$/.test(name))) {
    const stage = join(root, stageName);
    const children = await readdir(stage);
    if (children.length > 100) throw cacheError("storage", "ambiguous unpublished intent");
    children.sort();
    const stageStat = await lstat(stage, { bigint: true });
    if (!stageStat.isDirectory() || stageStat.isSymbolicLink() || (Number(stageStat.mode) & 0o777) !== 0o700)
      throw cacheError("storage", "invalid unpublished intent staging directory");
    for (let i = 0; i < children.length; i++) {
      const match = /^\.cw-intent-(\d{3})-([A-Za-z0-9_-]{1,150})$/.exec(children[i]);
      if (!match || Number(match[1]) !== i) throw cacheError("storage", "malformed unpublished intent");
      const marker = join(stage, children[i]);
      const st = await lstat(marker, { bigint: true });
      if (!st.isDirectory() || st.isSymbolicLink() || (Number(st.mode) & 0o777) !== 0o700)
        throw cacheError("storage", "invalid unpublished intent entry");
    }
    for (const child of children) await rmdir(join(stage, child));
    const stageHandle = await open(stage, "r");
    try {
      await stageHandle.sync();
    } finally {
      await stageHandle.close();
    }
    await rmdir(stage);
  }
  const parent = await open(root, "r");
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
}
