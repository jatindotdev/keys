import { normalize, warningDaysFor } from './kinds';
import { currentVersion, hasConflict } from './merge';
import type { Credential, CredentialVersion, Environment, Tag, VaultDoc } from './model';

/**
 * Read-only views of the vault for the UI: the list, filters, search, and what
 * needs attention. Pure, so they're cheap to test and memoise.
 */

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Local midnight of a time, as a UTC timestamp so days are always 24 hours apart. */
function startOfDay(time: number): number {
  const d = new Date(time);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

/**
 * Calendar days from `now` to `iso` in the local time zone: 0 for any time today,
 * -1 for any time yesterday. Dividing raw milliseconds instead would call an edit
 * made a minute ago "yesterday".
 */
export function calendarDaysFrom(now: number, iso: string): number {
  return Math.round((startOfDay(Date.parse(iso)) - startOfDay(now)) / MS_PER_DAY);
}

export type View = 'all' | 'expiring' | 'rotation' | 'conflicts' | 'deleted';

export interface Row {
  id: string;
  credential: Credential;
  current: CredentialVersion;
  conflict: boolean;
  /** Days until it expires (negative once expired); undefined without a date. */
  expiresInDays?: number;
  /** Days until rotation is due (negative when overdue); undefined without a reminder. */
  rotationDueInDays?: number;
}

/** When a secret field last changed: the oldest version since which every secret value is the same. */
export function lastChanged(credential: Credential, secretKeys: (key: string) => boolean): string {
  const current = currentVersion(credential);
  const secrets = (v: CredentialVersion) =>
    JSON.stringify(
      Object.entries(v.fields)
        .filter(([key]) => secretKeys(key))
        .toSorted(([a], [b]) => a.localeCompare(b)),
    );
  const now = secrets(current);
  let since = current.createdAt;
  for (let i = credential.versions.length - 1; i >= 0; i--) {
    const version = credential.versions[i];
    if (!version || version.deleted) continue;
    if (secrets(version) !== now) break;
    since = version.createdAt;
  }
  return since;
}

export function toRow(
  credential: Credential,
  now: Date,
  secretKeys: (kind: string, key: string) => boolean,
): Row {
  const current = currentVersion(credential);
  const row: Row = { id: credential.id, credential, current, conflict: hasConflict(credential) };
  if (current.expiresAt) {
    row.expiresInDays = calendarDaysFrom(now.getTime(), current.expiresAt);
  }
  if (current.rotateEveryDays) {
    const changed = lastChanged(credential, (key) => secretKeys(current.kind, key));
    const due = Date.parse(changed) + current.rotateEveryDays * MS_PER_DAY;
    row.rotationDueInDays = calendarDaysFrom(now.getTime(), new Date(due).toISOString());
  }
  return row;
}

export interface Filter {
  view: View;
  /** Tag ids; a credential must carry every one. */
  tags?: readonly string[];
  environment?: Environment;
  query?: string;
  warningDays: number;
}

/** Lowercase words of everything searchable about a version, never its secret values. */
function haystack(version: CredentialVersion, extra: string[]): string {
  return [
    version.name,
    version.kind,
    version.provider ?? '',
    version.providerCredential ?? '',
    version.environment ?? '',
    ...Object.keys(version.fields),
    ...Object.keys(version.files),
    ...Object.values(version.env),
    ...extra,
  ]
    .join(' ')
    .toLowerCase();
}

/** The search prefix that matches a tag by name: `tag:splito`. */
export const TAG_SEARCH_PREFIX = 'tag:';

/**
 * Splits a search into plain words and `tag:` terms. Words are lowercased; a tag
 * term is normalised (`normalize` in kinds: no case, spaces, dots, dashes or
 * underscores), so `tag:nidus-labs` finds "Nidus Labs".
 */
export function parseQuery(query: string): { words: string[]; tagTerms: string[] } {
  const words: string[] = [];
  const tagTerms: string[] = [];
  for (const word of query.toLowerCase().split(/\s+/).filter(Boolean)) {
    if (word.startsWith(TAG_SEARCH_PREFIX)) {
      const term = normalize(word.slice(TAG_SEARCH_PREFIX.length));
      if (term) tagTerms.push(term);
    } else words.push(word);
  }
  return { words, tagTerms };
}

/** The version's tags that still exist, in its order. */
export function tagsOf(version: CredentialVersion, tags: readonly Tag[]): Tag[] {
  const byId = new Map(tags.map((t) => [t.id, t]));
  return version.tags.flatMap((id) => {
    const tag = byId.get(id);
    return tag ? [tag] : [];
  });
}

/**
 * The rows for a filter, sorted for reading: by name, except the attention views,
 * which put the most urgent first. Search matches every word anywhere in the
 * name, kind, provider, tag names, field names, file names and env names; a
 * `tag:name` term needs a tag whose name starts with it.
 */
export function rows(
  vault: VaultDoc,
  filter: Filter,
  now: Date,
  secretKeys: (kind: string, key: string) => boolean,
  searchExtra: (version: CredentialVersion) => string[] = () => [],
): Row[] {
  const { words, tagTerms } = parseQuery(filter.query ?? '');
  const out: Row[] = [];
  for (const credential of Object.values(vault.credentials)) {
    const row = toRow(credential, now, secretKeys);
    const { current } = row;
    if (filter.view === 'deleted' ? !current.deleted : current.deleted) continue;
    if (filter.tags?.some((id) => !current.tags.includes(id))) continue;
    if (filter.environment && current.environment !== filter.environment) continue;
    if (
      filter.view === 'expiring' &&
      !(
        row.expiresInDays !== undefined &&
        row.expiresInDays <= warningDaysFor(current.kind, filter.warningDays, vault.customKinds)
      )
    )
      continue;
    if (
      filter.view === 'rotation' &&
      !(row.rotationDueInDays !== undefined && row.rotationDueInDays <= 0)
    )
      continue;
    if (filter.view === 'conflicts' && !row.conflict) continue;
    if (words.length > 0 || tagTerms.length > 0) {
      const own = tagsOf(current, vault.tags);
      if (!tagTerms.every((term) => own.some((t) => normalize(t.name).startsWith(term)))) continue;
      const text = haystack(current, [...own.map((t) => t.name), ...searchExtra(current)]);
      if (!words.every((word) => text.includes(word))) continue;
    }
    out.push(row);
  }
  if (filter.view === 'expiring') {
    out.sort((a, b) => (a.expiresInDays ?? 0) - (b.expiresInDays ?? 0));
  } else if (filter.view === 'rotation') {
    out.sort((a, b) => (a.rotationDueInDays ?? 0) - (b.rotationDueInDays ?? 0));
  } else {
    out.sort((a, b) =>
      a.current.name.localeCompare(b.current.name, undefined, { sensitivity: 'base' }),
    );
  }
  return out;
}

/** Counts for the sidebar's attention views. */
export function attention(
  vault: VaultDoc,
  now: Date,
  secretKeys: (kind: string, key: string) => boolean,
): { expiring: number; expired: number; rotation: number; conflicts: number } {
  const counts = { expiring: 0, expired: 0, rotation: 0, conflicts: 0 };
  for (const credential of Object.values(vault.credentials)) {
    const row = toRow(credential, now, secretKeys);
    if (row.current.deleted) continue;
    if (row.expiresInDays !== undefined) {
      if (row.expiresInDays < 0) counts.expired++;
      else if (
        row.expiresInDays <=
        warningDaysFor(row.current.kind, vault.settings.expiryWarningDays, vault.customKinds)
      )
        counts.expiring++;
    }
    if (row.rotationDueInDays !== undefined && row.rotationDueInDays <= 0) counts.rotation++;
    if (row.conflict) counts.conflicts++;
  }
  return counts;
}
