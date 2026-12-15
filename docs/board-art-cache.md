# Board art cache primitives

These modules are internal filesystem building blocks. They do not fetch art,
apply generation policy, manage reader leases, enforce quota, or expose a public
store API.

## Root and verified parents

boardArtRoot(origin, env) parses the configured origin before selecting a
cache location. Disabled and invalid origins return null. A valid origin
returns exactly { canonicalOrigin, path }, where path is the SHA-256 of the
canonical UTF-8 origin below cw-cockpit/board-art in the absolute XDG cache
directory, macOS Library/Caches, or ~/.cache.

openBoardArtParent(root, relativeParent) is standalone and creates nothing.
It returns an opaque open parent handle, or { status: "missing" } after a
trusted ancestor has been synced and the missing path rechecked. Missing does
not carry a handle. The caller closes an open standalone handle. Transaction
parents are opened through tx.openParent; the wrapper closes those handles
after admitted work drains.

Trusted system directories belong to UID 0; ordinary user directories belong
to the effective UID. They cannot be group or other writable. A root-owned
sticky temporary ancestor is accepted only when the path continues through a
private user-owned child. Cache-owned directories use mode 0700; new files
use 0600. Opens reject links and compare the path and opened descriptor
identity. Absence is useful only after syncing and rechecking the containing
directory.

Caller data paths use lowercase ASCII components matching
^[a-z0-9][a-z0-9._-]{0,254}$, without a trailing dot. Paths use literal
slashes, contain no empty components, and are not decoded or normalized.
Only parent arguments accept the empty string, meaning the origin root.
Single names contain exactly one component. replacement-* and .cw-*
coordination names are reserved. Invalid caller paths are invalid-input;
corrupt on-disk evidence is storage.

## Reads and removal

readBounded(parent, name, maxBytes) returns a present buffer and file
identity, including for an empty file, or a proven missing result. It checks
the stat size before reading, caps reads, rejects special files and hard links,
and verifies identity and size after the read.

Before removeDurably, capture immutable evidence containing both
parentIdentity and the file identity; optionally bind exact content with
{ bytes, sha256 }. Reuse the same evidence after reopening the parent for a
retry. A successful removal or already-absent result follows a sync and
identity check of the original parent. A substituted directory is a storage
failure.

## Transactions and replacement

withBoardArtTransaction(root, callback, options) serializes work for one
origin. options.timeoutMs is an integer from 0 through 30,000 milliseconds;
the default is 3,000. Zero expires before callback entry. Invalid values are
invalid-input; acquisition expiry is transaction-timeout. Recursion for
the same origin is rejected.

Claims are retained under `.cw-claims` in flat, private token namespaces. The
genesis slot and each owner have one immutable `.cw-next/claim` successor
reference. A new private owner namespace carries its full PID and random token;
the reference binds that namespace's device and inode. A predecessor can
advance only after a verified `.cw-released` marker or an ESRCH probe followed
by identity and slot rechecks. EPERM and uncertain probes leave the claim in
place. No age-based takeover is used.

After acquiring the owner and successfully reconciling cache evidence, the
transaction publishes and syncs a monotonic `.cw-anchor-*` naming that exact
owner identity. Only then may it retire older, released owner namespaces under
identity-bound `.cw-retired-*` names. Anchor publication precedes lineage
removal, so a crash during compaction resumes from the newest durable anchor.
The release proof of the anchored predecessor remains intact until the next
transaction has reconciled its dependent evidence. A failed release retains
the exact local claim in memory; a later same-process call retries its release
before starting work. Reconciliation or compaction failure still attempts
durable release before returning. If release also fails, the typed storage
wrapper preserves both failures through `callbackError` and
`finalizationError.cause`.

tx.openParent, tx.read, tx.remove, tx.run, and
replaceBoardArtFile register their work synchronously. The wrapper closes
admission when the callback settles and drains every registered operation.
When the callback fulfilled, the first rejected operation in registration
order becomes the primary error, even if the callback caught it. A rejected
callback takes precedence. Every owned parent close is attempted in
registration order, followed by durable release. One finalization failure is
the exact finalizationError.cause; multiple failures are retained in an
AggregateError in close order followed by release, preserving non-Error
values and nested aggregates. If primary work and finalization both fail, the
typed wrapper carries callbackError, finalizationError, and
cause === finalizationError.

replaceBoardArtFile(tx, path, bytes, { guard }) validates and snapshots its
input synchronously before suspension. The guard receives only the numeric
coexisting-byte peak (oldBytes + newBytes); false declines before intent
publication. Intent is published before exclusive scratch creation. Scratch
identity is bound before writing, file contents are synced before same-parent
rename, and the target parent is synced before evidence retirement. A failure
may leave evidence for the next transaction to reconcile. Do not infer that a
failed call left the target unchanged.
After intent publication, a failed replacement marks the current transaction's
mutation state uncertain and rejects later replacements in that transaction.
The next transaction authenticates and settles the intent before callback
admission.

After the target-parent sync, retirement first renames the complete evidence
unit to an identity-bound `.cw-replacement-cleanup.*` entry and syncs the origin
directory. Cleanup removes only recognized marker directories and syncs their
parent after each removal. A later transaction syncs and rechecks the cleanup
namespace before resuming interrupted retirement. A mismatched or unexpected
retirement entry blocks callback admission.
