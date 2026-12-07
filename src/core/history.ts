import { ENVIRONMENT_LABELS, kind, kindLabel } from './kinds';
import { appendVersion, heads } from './merge';
import type { Credential, CredentialVersion, VaultDoc } from './model';
import { lowerFirst, providerCredential, providerName } from './providers';

/**
 * A credential's history in words, shared by the web's History sheet and `keys history`:
 * titles, what each version changed (names of fields, files and tags, never a value), and
 * restoring a version. Pure apart from `restoreVersion`, which appends to the credential
 * it's given (a draft inside `Session.save`).
 */

export type VersionContent = Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'>;

/** A version's content without its identity, to append as a new version. */
export function contentOf(v: CredentialVersion): VersionContent {
  const {
    versionId: _versionId,
    parents: _parents,
    createdAt: _createdAt,
    ...content
  } = structuredClone(v);
  return content;
}

export function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two versions hold the same content, ignoring when and from what they were made. */
export function sameContent(a: CredentialVersion, b: CredentialVersion): boolean {
  return same(
    { ...contentOf(a), deleted: Boolean(a.deleted) },
    { ...contentOf(b), deleted: Boolean(b.deleted) },
  );
}

/** Newest first, ties broken by id so every device lists them alike. */
export function newestFirst(c: Credential): CredentialVersion[] {
  return c.versions.toSorted(
    (a, b) =>
      Date.parse(b.createdAt) - Date.parse(a.createdAt) || (a.versionId < b.versionId ? 1 : -1),
  );
}

/**
 * Appends `content` as the credential's newest version, made from every head, so
 * restoring or keeping a version also settles an edit made in two places.
 */
export function restoreVersion(c: Credential, content: VersionContent): CredentialVersion {
  return appendVersion(
    c,
    content,
    heads(c).map((v) => v.versionId),
  );
}

/** "every day", "every 90 days": a rotation interval. `start` capitalises it to open a line. */
export function everyDays(days: number, start = false): string {
  const every = start ? 'Every' : 'every';
  return days === 1 ? `${every} day` : `${every} ${days} days`;
}

/** What kind of change a version was: Created, Edited, Deleted, Restored, or Kept one of two edits. */
export function versionTitle(v: CredentialVersion, byId: Map<string, CredentialVersion>): string {
  const parent = v.parents[0] ? byId.get(v.parents[0]) : undefined;
  if (v.parents.length === 0) return 'Created';
  if (v.parents.length > 1) return 'Kept one of two edits';
  if (v.deleted && !parent?.deleted) return 'Deleted';
  if (!v.deleted && parent?.deleted) return 'Restored';
  return 'Edited';
}

/** `a`, `a and b`, `a, b and c`. */
export function joinList(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;
}

/** The provider and its credential, "Stripe secret key", or "" without one. */
export function providerLabel(v: Pick<CredentialVersion, 'provider' | 'providerCredential'>) {
  if (!v.provider) return '';
  const credential = v.providerCredential
    ? providerCredential(v.provider, v.providerCredential)
    : undefined;
  return credential
    ? `${providerName(v.provider)} ${lowerFirst(credential.label)}`
    : providerName(v.provider);
}

/** A date as YYYY-MM-DD, for callers without a locale to show dates in. */
export function isoDay(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * What a version changed from the one it was made from, in words. Secret values never
 * appear: fields and files are named, not shown. `formatDate` writes the expiry date.
 */
export function describeChanges(
  prev: CredentialVersion | undefined,
  v: CredentialVersion,
  vault: Pick<VaultDoc, 'tags' | 'customKinds'>,
  formatDate: (iso: string) => string = isoDay,
): string[] {
  const custom = vault.customKinds;
  const tagName = (id: string) => vault.tags.find((t) => t.id === id)?.name ?? 'a deleted tag';
  const list = (ids: string[]) => ids.map(tagName).join(', ');
  if (!prev) {
    return [`${kindLabel(v.kind, custom)}${v.tags.length ? ` in ${list(v.tags)}` : ''}.`];
  }
  const out: string[] = [];
  if (prev.name !== v.name) out.push(`Renamed from “${prev.name}” to “${v.name}”.`);
  if (prev.kind !== v.kind) out.push(`Kind changed to ${kindLabel(v.kind, custom)}.`);
  if (prev.provider !== v.provider || prev.providerCredential !== v.providerCredential) {
    out.push(v.provider ? `Provider set to ${providerLabel(v)}.` : 'Provider removed.');
  }
  const tagged = v.tags.filter((id) => !prev.tags.includes(id));
  const untagged = prev.tags.filter((id) => !v.tags.includes(id));
  if (tagged.length > 0) out.push(`Added to ${list(tagged)}.`);
  if (untagged.length > 0) out.push(`Removed from ${list(untagged)}.`);
  if (prev.environment !== v.environment) {
    out.push(
      v.environment
        ? `Environment set to ${ENVIRONMENT_LABELS[v.environment]}.`
        : 'Environment removed.',
    );
  }
  const def = kind(v.kind, custom);
  const fieldLabel = (key: string) => def?.fields.find((f) => f.key === key)?.label ?? key;
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const key of new Set([...Object.keys(prev.fields), ...Object.keys(v.fields)])) {
    const before = prev.fields[key];
    const after = v.fields[key];
    if (before === after) continue;
    if (!before) added.push(fieldLabel(key));
    else if (!after) removed.push(fieldLabel(key));
    else changed.push(fieldLabel(key));
  }
  if (changed.length) out.push(`Changed ${joinList(changed)}.`);
  if (added.length) out.push(`Added ${joinList(added)}.`);
  if (removed.length) out.push(`Removed ${joinList(removed)}.`);
  for (const name of new Set([...Object.keys(prev.files), ...Object.keys(v.files)])) {
    const before = prev.files[name];
    const after = v.files[name];
    if (before?.id === after?.id) continue;
    out.push(
      !before
        ? `Added the file ${name}.`
        : !after
          ? `Removed the file ${name}.`
          : `Replaced the file ${name}.`,
    );
  }
  if (prev.expiresAt !== v.expiresAt) {
    out.push(v.expiresAt ? `Expiry set to ${formatDate(v.expiresAt)}.` : 'Expiry removed.');
  }
  if (prev.rotateEveryDays !== v.rotateEveryDays) {
    out.push(
      v.rotateEveryDays
        ? `Rotation reminder ${everyDays(v.rotateEveryDays)}.`
        : 'Rotation reminder off.',
    );
  }
  if (!same(prev.env, v.env)) out.push('Env names changed.');
  if (prev.notes !== v.notes) out.push(v.notes ? 'Notes changed.' : 'Notes removed.');
  return out;
}
