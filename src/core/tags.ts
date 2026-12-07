import { appendVersion, currentVersion } from './merge';
import { newId, TAG_COLOURS, type Tag, type TagColour, type VaultDoc } from './model';

/**
 * Tags: folders a credential can be in several of at once. Pure helpers shared by the
 * sidebar, the editor, import and settings. Every change to a credential's tags is a new
 * version, so history shows when it moved.
 */

/** The icon a new tag gets until one is picked. */
export const DEFAULT_TAG_ICON = 'folder';

/** The key two tag names are compared by: trimmed, without case. */
export function tagKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

/** The tag with this name, compared without case or surrounding spaces. */
export function findTagByName<T extends { name: string }>(
  name: string,
  tags: readonly T[],
): T | undefined {
  const key = tagKey(name);
  return key ? tags.find((t) => tagKey(t.name) === key) : undefined;
}

/**
 * Why `name` can't be a tag's name, or undefined when it can: it must not be blank, and no
 * other tag may have it (without case). `selfId` is the tag being renamed, which may keep it.
 */
export function tagNameError(
  name: string,
  tags: readonly Tag[],
  selfId?: string,
): string | undefined {
  if (!name.trim()) return 'Give the tag a name.';
  const same = findTagByName(name, tags);
  return same && same.id !== selfId ? 'A tag already has this name.' : undefined;
}

/** The first colour no tag uses yet, so a new tag stands out without picking; then they cycle. */
export function freeColour(tags: readonly { colour: TagColour }[]): TagColour {
  const used = new Set(tags.map((t) => t.colour));
  return (
    TAG_COLOURS.find((c) => !used.has(c)) ??
    TAG_COLOURS[tags.length % TAG_COLOURS.length] ??
    'slate'
  );
}

/** A new tag with a fresh id, the default icon and a free colour. */
export function makeTag(name: string, existing: readonly Tag[]): Tag {
  return { id: newId(), name: name.trim(), icon: DEFAULT_TAG_ICON, colour: freeColour(existing) };
}

/** How many live credentials carry each tag (by id). */
export function tagCounts(vault: Pick<VaultDoc, 'credentials'>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const credential of Object.values(vault.credentials)) {
    const v = currentVersion(credential);
    if (v.deleted) continue;
    for (const id of v.tags) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

/**
 * Deletes a tag inside a save: removes it from the vault, and from every credential whose
 * current version carries it, each as a new version so history still shows it was there.
 * Returns how many credentials changed.
 */
export function deleteTag(draft: VaultDoc, tagId: string): number {
  draft.tags = draft.tags.filter((t) => t.id !== tagId);
  let changed = 0;
  for (const credential of Object.values(draft.credentials)) {
    const current = currentVersion(credential);
    if (!current.tags.includes(tagId)) continue;
    const { versionId: _id, parents: _parents, createdAt: _created, ...rest } = current;
    appendVersion(credential, { ...rest, tags: current.tags.filter((id) => id !== tagId) });
    changed++;
  }
  return changed;
}

/**
 * Adds tags a form created before saving (pending, with ids already made), skipping any
 * whose name another device took meanwhile: those ids map to the existing tag. Returns
 * the id each pending tag ended up as.
 */
export function addPendingTags(draft: VaultDoc, pending: readonly Tag[]): Map<string, string> {
  const ids = new Map<string, string>();
  for (const tag of pending) {
    const same = draft.tags.find((t) => t.id === tag.id) ?? findTagByName(tag.name, draft.tags);
    if (same) ids.set(tag.id, same.id);
    else {
      draft.tags.push({ ...tag });
      ids.set(tag.id, tag.id);
    }
  }
  return ids;
}

/**
 * Every icon id a tag can pick, in the chooser's order: the ids of `TAG_ICON_GROUPS`
 * (`src/features/tags/tag-icons.ts`, which holds the glyphs). A test keeps the two equal.
 */
export const TAG_ICON_IDS: readonly string[] = [
  'folder',
  'tag',
  'star',
  'flag',
  'home',
  'briefcase',
  'rocket',
  'test',
  'app',
  'store',
  'game',
  'mail',
  'globe',
  'browser',
  'link',
  'webhook',
  'server',
  'terminal',
  'code',
  'container',
  'git',
  'cloud',
  'cloud-upload',
  'cloud-server',
  'database',
  'chart',
  'analytics',
  'drive',
  'money',
  'card',
  'wallet',
  'cart',
  'brain',
  'sparkles',
  'robot',
  'chat',
  'laptop',
  'desktop',
  'tablet',
  'watch',
  'key',
  'lock',
  'shield',
  'fingerprint',
];
