/**
 * Which project each import candidate goes to. Pure, so the rules are tested
 * without a page: candidates are grouped by the folder they came from, a folder
 * named like an existing project starts on it, any other folder offers a new
 * project named after it, and a choice made by hand always wins.
 *
 * A choice is a picker value: `NO_PROJECT`, an existing project's id, or
 * `new:<key>` for a pending new project (see `newChoice`).
 */

/** The picker value for "no project". */
export const NO_PROJECT = 'none';

/** The top picker's value while it hasn't been set: every folder keeps its own default. */
export const BY_FOLDER = 'by-folder';

const NEW_PREFIX = 'new:';

/** A project the import would create, shared by every folder that normalises to `key`. */
export interface PendingProject {
  key: string;
  name: string;
  hue: number;
}

/** A source folder and the candidates read from it, in the order they were found. */
export interface FolderGroup<T> {
  /** The relative directory, without a trailing slash; `''` for loose files and pasted text. */
  folder: string;
  items: T[];
}

/** The choices made in the review, from broadest to narrowest. */
export interface ProjectChoices {
  /** The "Set all" picker, or `BY_FOLDER` while it hasn't been touched. */
  top: string;
  /** Folder pickers changed by hand. */
  groups: Readonly<Record<string, string>>;
  /** Row pickers changed by hand, by candidate id. */
  rows: Readonly<Record<string, string>>;
}

export const NO_CHOICES: ProjectChoices = { top: BY_FOLDER, groups: {}, rows: {} };

/** The directory part of a relative path; `''` when there is none. */
export function folderOf(source: string): string {
  const slash = source.lastIndexOf('/');
  return slash < 0 ? '' : source.slice(0, slash);
}

/** A name reduced for matching: lower case, without spaces, dashes or underscores. */
export function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[\s_-]+/g, '');
}

/** A folder's last segment as a project name: `splito-api` becomes `Splito Api`. */
export function titleFromFolder(folder: string): string {
  const last = folder.slice(folder.lastIndexOf('/') + 1);
  return last
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

export const newChoice = (key: string) => `${NEW_PREFIX}${key}`;

/** The pending project's key when `choice` is one, else undefined. */
export function pendingKey(choice: string): string | undefined {
  return choice.startsWith(NEW_PREFIX) ? choice.slice(NEW_PREFIX.length) : undefined;
}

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

/** The existing project a folder's last segment names, if any. */
export function matchProject<P extends { name: string }>(
  folder: string,
  projects: readonly P[],
): P | undefined {
  const key = normalizeName(folder.slice(folder.lastIndexOf('/') + 1));
  if (!key) return undefined;
  return projects.find((p) => normalizeName(p.name) === key);
}

/**
 * Each folder's starting choice, and the new projects those choices point at.
 * Folders that normalise to the same name share one pending project; each new
 * project takes the next hue no project (existing or pending) uses yet.
 */
export function folderDefaults(
  folders: readonly string[],
  projects: readonly { id: string; name: string; hue: number }[],
  hues: readonly number[],
): { defaults: Record<string, string>; pending: PendingProject[] } {
  const defaults: Record<string, string> = {};
  const pending: PendingProject[] = [];
  const used = new Set(projects.map((p) => p.hue));
  for (const folder of folders) {
    const existing = matchProject(folder, projects);
    const name = titleFromFolder(folder);
    const key = normalizeName(name);
    if (existing) defaults[folder] = existing.id;
    else if (!key) defaults[folder] = NO_PROJECT;
    else {
      if (!pending.some((p) => p.key === key)) {
        const hue = hues.find((h) => !used.has(h)) ?? hues[pending.length % hues.length] ?? 0;
        used.add(hue);
        pending.push({ key, name, hue });
      }
      defaults[folder] = newChoice(key);
    }
  }
  return { defaults, pending };
}

/** A folder's choice: set by hand, else the top picker once set, else its default. */
export function groupChoice(
  folder: string,
  choices: ProjectChoices,
  defaults: Readonly<Record<string, string>>,
): string {
  return (
    choices.groups[folder] ??
    (choices.top === BY_FOLDER ? undefined : choices.top) ??
    defaults[folder] ??
    NO_PROJECT
  );
}

/** A row's choice: set by hand, else its folder's. */
export function rowChoice(
  id: string,
  folder: string,
  choices: ProjectChoices,
  defaults: Readonly<Record<string, string>>,
): string {
  return choices.rows[id] ?? groupChoice(folder, choices, defaults);
}

/** The pending projects at least one of `used` points at, in their listed order. */
export function pendingInUse(
  pending: readonly PendingProject[],
  used: Iterable<string>,
): PendingProject[] {
  const keys = new Set<string>();
  for (const choice of used) {
    const key = pendingKey(choice);
    if (key) keys.add(key);
  }
  return pending.filter((p) => keys.has(p.key));
}
