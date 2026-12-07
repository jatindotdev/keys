import { appendVersion, currentVersion } from '@/core/merge';
import { newId, type CredentialVersion, type FileRef, type Tag, type VaultDoc } from '@/core/model';
import type { Candidate } from '@/core/recognize';
import { addPendingTags } from '@/core/tags';

import { isSuggested, newTagsInUse } from './folder-tags';

/**
 * The import rules the web's Import page and `keys import` share, with no I/O: which
 * folders are left out, how files are batched for recognition, how repeated names are
 * told apart, which candidates clash with the vault, and the one save that adds them.
 */

/** Folders that never hold credentials worth importing and can hold thousands of files. */
export const SKIPPED_FOLDERS: ReadonlySet<string> = new Set([
  '.git',
  'node_modules',
  '.DS_Store',
  '__MACOSX',
  '.next',
  'dist',
  'build',
  'Pods',
]);

/** More files than this in one import is almost surely the wrong folder; the rest are left out. */
export const MAX_FILES = 5000;

/**
 * Files recognised per pass. Small enough that a pass never blocks the page for long,
 * large enough that a whole folder of siblings usually lands together.
 */
export const BATCH_FILES = 40;

/**
 * Splits files into batches that keep each folder together, so siblings (a key and its
 * `.pub`, a certificate and its key) are recognised in the same pass. A folder bigger
 * than `size` becomes a batch of its own.
 */
export function batchByFolder<T extends { path: string }>(
  files: readonly T[],
  size: number,
): T[][] {
  const folders = new Map<string, T[]>();
  for (const f of files) {
    const folder = f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '';
    const list = folders.get(folder) ?? [];
    list.push(f);
    folders.set(folder, list);
  }
  const batches: T[][] = [];
  let current: T[] = [];
  for (const group of folders.values()) {
    if (current.length > 0 && current.length + group.length > size) {
      batches.push(current);
      current = [];
    }
    current.push(...group);
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

/** Renames repeats among the incoming candidates and the names already in review (" 2", " 3"). */
export function dedupeAgainst(existing: readonly string[], incoming: Candidate[]): Candidate[] {
  const seen = new Map<string, number>();
  for (const name of existing) {
    const key = name.toLowerCase();
    seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  return incoming.map((c) => {
    const key = c.name.toLowerCase();
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n > 1 ? { ...c, name: `${c.name} ${n}` } : c;
  });
}

/** Tag ids in a stable order, as one key. */
export function tagSetKey(ids: readonly string[]): string {
  return ids.toSorted().join('\n');
}

/**
 * Names already used by live credentials with exactly the same tags (lowercased, keyed by
 * `tagSetKey`), for clash flags. A new tag has no credentials yet, so never clashes.
 */
export function takenNames(vault: Pick<VaultDoc, 'credentials'>): Map<string, Set<string>> {
  const byTags = new Map<string, Set<string>>();
  for (const credential of Object.values(vault.credentials)) {
    const v = currentVersion(credential);
    if (v.deleted) continue;
    const key = tagSetKey(v.tags);
    const names = byTags.get(key) ?? new Set<string>();
    names.add(v.name.trim().toLowerCase());
    byTags.set(key, names);
  }
  return byTags;
}

/** Whether a candidate's name is taken by a credential with exactly these tags. */
export function clashes(
  taken: ReadonlyMap<string, ReadonlySet<string>>,
  name: string,
  tags: readonly string[],
): boolean {
  return taken.get(tagSetKey(tags))?.has(name.trim().toLowerCase()) ?? false;
}

/** The new credential's first version, from a reviewed candidate and its stored files. */
export function firstVersion(
  c: Candidate,
  files: Record<string, FileRef>,
  tags: string[],
): Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'> {
  const v: Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'> = {
    kind: c.kind,
    name: c.name.trim(),
    tags,
    notes: '',
    fields: c.fields,
    files,
    env: c.env,
    importedFrom: c.source,
  };
  if (c.provider) v.provider = c.provider;
  if (c.providerCredential) v.providerCredential = c.providerCredential;
  if (c.environment) v.environment = c.environment;
  if (c.expiresAt) v.expiresAt = c.expiresAt;
  if (c.expiresSource) v.expiresSource = c.expiresSource;
  return v;
}

/** The new tags an import makes, with real ids, and each chosen id's real one. */
export interface NewTags {
  creating: Tag[];
  realId: Map<string, string>;
}

/**
 * The suggested and typed tags at least one chosen candidate uses. Suggested tags
 * (`new:<key>`) get real ids now; typed ones already have them.
 */
export function tagsToCreate(
  newTags: readonly Tag[],
  choices: readonly (readonly string[])[],
): NewTags {
  const pairs = newTagsInUse(newTags, choices).map((t) => ({
    from: t.id,
    tag: { ...t, id: isSuggested(t.id) ? newId() : t.id },
  }));
  return {
    creating: pairs.map((p) => p.tag),
    realId: new Map(pairs.map((p) => [p.from, p.tag.id])),
  };
}

/** A chosen candidate with its files already encrypted and stored. */
export interface PreparedImport {
  candidate: Candidate;
  files: Record<string, FileRef>;
  /** Tag ids as chosen in the review (existing, suggested or typed). */
  tags: readonly string[];
}

/**
 * Adds the new tags and every prepared credential to `draft`; run inside `Session.save`.
 * On a conflict it runs again on the newer vault: a tag made there under the same name in
 * the meantime is reused rather than doubled. Returns how many tags were made and each
 * credential's final tag ids, in order.
 */
export function addImported(
  draft: VaultDoc,
  prepared: readonly PreparedImport[],
  { creating, realId }: NewTags,
): { created: number; saved: string[][] } {
  const before = draft.tags.length;
  const ids = addPendingTags(draft, creating);
  const created = draft.tags.length - before;
  const known = new Set(draft.tags.map((t) => t.id));
  const saved = prepared.map(({ tags }) => [
    ...new Set(
      tags
        .map((id) => realId.get(id) ?? id)
        .map((id) => ids.get(id) ?? id)
        .filter((id) => known.has(id)),
    ),
  ]);
  for (const [index, { candidate, files }] of prepared.entries()) {
    const credential = { id: newId(), versions: [] };
    appendVersion(credential, firstVersion(candidate, files, saved[index] ?? []), []);
    draft.credentials[credential.id] = credential;
  }
  return { created, saved };
}
