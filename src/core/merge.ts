import {
  type Credential,
  type CredentialVersion,
  newId,
  type VaultDoc,
  type VaultSettings,
} from './model';

/**
 * Versions and merging for the vault document. Everything here is pure apart from
 * `appendVersion`, which appends to the credential it's given (callers use it on
 * the draft inside `VaultSession.save`).
 *
 * A credential's history is a small graph: each version names the version(s) it
 * was made from in `parents`. A head is a version nothing else was made from.
 * One head is the normal case; two or more mean two devices edited the same
 * version, which the UI shows as "Edited in two places" until one is picked.
 */

/** Versions that no other version names as a parent, oldest first. */
export function heads(c: Credential): CredentialVersion[] {
  const named = new Set<string>();
  for (const v of c.versions) for (const p of v.parents) named.add(p);
  return c.versions.filter((v) => !named.has(v.versionId));
}

/**
 * Orders versions by `createdAt`, then by `versionId`, so every device picks the
 * same one even when two clocks agree to the millisecond.
 */
function compareVersions(a: CredentialVersion, b: CredentialVersion): number {
  const byTime = Date.parse(a.createdAt) - Date.parse(b.createdAt);
  if (byTime !== 0) return byTime;
  if (a.versionId === b.versionId) return 0;
  return a.versionId < b.versionId ? -1 : 1;
}

/**
 * The credential as the app shows it: the newest head. Throws for a credential
 * with no versions, which the app never writes.
 */
export function currentVersion(c: Credential): CredentialVersion {
  let best: CredentialVersion | undefined;
  for (const v of heads(c)) if (!best || compareVersions(v, best) > 0) best = v;
  if (!best) throw new Error('A credential has no versions.');
  return best;
}

/** Whether the credential was edited in two places and needs one picked. */
export function hasConflict(c: Credential): boolean {
  return heads(c).length > 1;
}

/**
 * Appends a new version to `c` and returns it. It's made from the current head
 * unless `parents` says otherwise: pass every head's id to resolve a conflict, or
 * `[]` for a credential's first version (an empty credential gets `[]` anyway).
 */
export function appendVersion(
  c: Credential,
  v: Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'>,
  parents?: string[],
): CredentialVersion {
  const madeFrom = parents ?? (c.versions.length > 0 ? [currentVersion(c).versionId] : []);
  const version: CredentialVersion = {
    ...structuredClone(v),
    versionId: newId(),
    parents: [...madeFrom],
    createdAt: new Date().toISOString(),
  };
  c.versions.push(version);
  return version;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Three-way merge of a list of records keyed by id. For each id: whichever side
 * left it as it was in `base` gives way to the side that changed it (including
 * adding or removing it). When both changed the same record, theirs wins, unless
 * they removed it and I edited it, in which case mine is kept so an edit is never
 * lost. Order follows theirs, with records only I added appended in my order.
 */
function mergeList<T>(base: T[], mine: T[], theirs: T[], idOf: (item: T) => string): T[] {
  if (sameValue(theirs, base)) return structuredClone(mine);
  if (sameValue(mine, base)) return structuredClone(theirs);
  const index = (items: T[]) => new Map(items.map((item) => [idOf(item), item]));
  const b = index(base);
  const m = index(mine);
  const t = index(theirs);
  const pick = (id: string): T | undefined => {
    const fromMine = m.get(id);
    const fromTheirs = t.get(id);
    if (sameValue(fromMine, b.get(id))) return fromTheirs;
    if (sameValue(fromTheirs, b.get(id))) return fromMine;
    return fromTheirs ?? fromMine;
  };
  const order = [...theirs.map(idOf), ...mine.map(idOf).filter((id) => !t.has(id))];
  const out: T[] = [];
  for (const id of order) {
    const item = pick(id);
    if (item !== undefined) out.push(structuredClone(item));
  }
  return out;
}

/**
 * Per setting: mine where only I changed it, otherwise theirs. Listing the keys
 * makes a new setting a type error here until it's merged too.
 */
function mergeSettings(
  base: VaultSettings,
  mine: VaultSettings,
  theirs: VaultSettings,
): VaultSettings {
  const pick = <K extends keyof VaultSettings>(key: K): VaultSettings[K] =>
    mine[key] !== base[key] && theirs[key] === base[key] ? mine[key] : theirs[key];
  return {
    autoLockMinutes: pick('autoLockMinutes'),
    clipboardClearSeconds: pick('clipboardClearSeconds'),
    expiryWarningDays: pick('expiryWarningDays'),
  };
}

/** Every version either side has, oldest first. Versions never change, so ids suffice. */
function unionVersions(mine: Credential, theirs: Credential): Credential {
  const seen = new Set(theirs.versions.map((v) => v.versionId));
  const versions = [...theirs.versions, ...mine.versions.filter((v) => !seen.has(v.versionId))];
  return { id: theirs.id, versions: structuredClone(versions).toSorted(compareVersions) };
}

const byId = (item: { id: string }) => item.id;

/**
 * Re-applies my changes since `base` on top of `theirs`, the newer document
 * another device saved first. Credentials are unioned version by version, so a
 * credential both sides edited ends up with two heads rather than losing one
 * edit. Projects, custom kinds and slots take my changes per record unless they
 * changed the same record (`mergeList`); settings take mine per field unless they
 * changed that field too. The result keeps their identity fields and my
 * `savedAt`.
 */
export function rebase(base: VaultDoc, mine: VaultDoc, theirs: VaultDoc): VaultDoc {
  const credentials: Record<string, Credential> = structuredClone(theirs.credentials);
  for (const [id, credential] of Object.entries(mine.credentials)) {
    const other = credentials[id];
    credentials[id] = other ? unionVersions(credential, other) : structuredClone(credential);
  }
  return {
    format: theirs.format,
    vaultId: theirs.vaultId,
    savedAt: mine.savedAt,
    credentials,
    projects: mergeList(base.projects, mine.projects, theirs.projects, byId),
    customKinds: mergeList(base.customKinds, mine.customKinds, theirs.customKinds, byId),
    slots: mergeList(base.slots, mine.slots, theirs.slots, (s) => s.slotId),
    settings: mergeSettings(base.settings, mine.settings, theirs.settings),
  };
}
