import type { Tag, TagColour } from '@/core/model';
import { DEFAULT_TAG_ICON, freeColour } from '@/core/tags';

/**
 * Which tags each import candidate gets. Pure, so the rules are tested without a page:
 * candidates are grouped by the folder they came from, a folder named like an existing
 * tag starts with that tag, any other folder suggests a new tag named after it, and a
 * choice made by hand always wins.
 *
 * A choice is a list of tag ids: existing tags, suggested ones (`new:<key>`, made only if
 * something still uses them at import), or tags typed into a picker during the review.
 */

const NEW_PREFIX = 'new:';

/** A source folder and the candidates read from it, in the order they were found. */
export interface FolderGroup<T> {
  /** The relative directory, without a trailing slash; `''` for loose files and pasted text. */
  folder: string;
  items: T[];
}

/** The choices made in the review, from broadest to narrowest. */
export interface TagChoices {
  /** The "Set all" picker; undefined while it hasn't been touched (each folder keeps its own). */
  top?: readonly string[];
  /** Folder pickers changed by hand. */
  groups: Readonly<Record<string, readonly string[]>>;
  /** Row pickers changed by hand, by candidate id. */
  rows: Readonly<Record<string, readonly string[]>>;
}

export const NO_CHOICES: TagChoices = { groups: {}, rows: {} };

/** The directory part of a relative path; `''` when there is none. */
export function folderOf(source: string): string {
  const slash = source.lastIndexOf('/');
  return slash < 0 ? '' : source.slice(0, slash);
}

/** A name reduced for matching: lower case, without spaces, dashes or underscores. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '');
}

/** A folder's last segment as a tag name: `splito-api` becomes `Splito Api`. */
export function titleFromFolder(folder: string): string {
  const last = folder.slice(folder.lastIndexOf('/') + 1);
  return last
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** The id of the tag a folder suggests, until the import makes it real. */
export const suggestedId = (key: string) => `${NEW_PREFIX}${key}`;

/** Whether an id is a suggested tag's. */
export const isSuggested = (id: string) => id.startsWith(NEW_PREFIX);

/** Groups items by their source folder, keeping the order folders were first seen. */
export function groupByFolder<T>(
  items: readonly T[],
  source: (item: T) => string,
): FolderGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const folder = folderOf(source(item));
    const list = groups.get(folder) ?? [];
    list.push(item);
    groups.set(folder, list);
  }
  return [...groups].map(([folder, list]) => ({ folder, items: list }));
}

/** The existing tag a folder's last segment names, if any. */
export function matchTag<T extends { name: string }>(
  folder: string,
  tags: readonly T[],
): T | undefined {
  const key = normalizeName(folder.slice(folder.lastIndexOf('/') + 1));
  if (!key) return undefined;
  return tags.find((t) => normalizeName(t.name) === key);
}

/**
 * Each folder's starting tags, and the new tags those suggest. Folders that normalise to
 * the same name share one suggestion; each takes the next colour no tag (existing or
 * suggested) uses yet.
 */
export function folderDefaults(
  folders: readonly string[],
  tags: readonly { id: string; name: string; colour: TagColour }[],
): { defaults: Record<string, string[]>; suggested: Tag[] } {
  const defaults: Record<string, string[]> = {};
  const suggested: Tag[] = [];
  for (const folder of folders) {
    const existing = matchTag(folder, tags);
    const name = titleFromFolder(folder);
    const key = normalizeName(name);
    if (existing) defaults[folder] = [existing.id];
    else if (!key) defaults[folder] = [];
    else {
      const id = suggestedId(key);
      if (!suggested.some((t) => t.id === id)) {
        suggested.push({
          id,
          name,
          icon: DEFAULT_TAG_ICON,
          colour: freeColour([...tags, ...suggested]),
        });
      }
      defaults[folder] = [id];
    }
  }
  return { defaults, suggested };
}

/** A folder's tags: set by hand, else the top picker once set, else its default. */
export function groupChoice(
  folder: string,
  choices: TagChoices,
  defaults: Readonly<Record<string, readonly string[]>>,
): readonly string[] {
  return choices.groups[folder] ?? choices.top ?? defaults[folder] ?? [];
}

/** A row's tags: set by hand, else its folder's. */
export function rowChoice(
  id: string,
  folder: string,
  choices: TagChoices,
  defaults: Readonly<Record<string, readonly string[]>>,
): readonly string[] {
  return choices.rows[id] ?? groupChoice(folder, choices, defaults);
}

/** The tags (suggested or typed) at least one of `used` points at, in their listed order. */
export function newTagsInUse(newTags: readonly Tag[], used: Iterable<readonly string[]>): Tag[] {
  const ids = new Set<string>();
  for (const choice of used) for (const id of choice) ids.add(id);
  return newTags.filter((t) => ids.has(t.id));
}

/** Two choices are the same set of tags. */
export function sameTags(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id));
}
