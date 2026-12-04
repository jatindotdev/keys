import { describe, expect, it } from 'vitest';

import { appendVersion, currentVersion } from './merge';
import { emptyVault, TAG_COLOURS, type Tag } from './model';
import { addPendingTags, deleteTag, findTagByName, freeColour, makeTag, tagCounts } from './tags';

const tag = (id: string, name = id): Tag => ({ id, name, icon: 'folder', colour: 'blue' });

function vaultWithCredentials() {
  const vault = emptyVault();
  vault.tags = [tag('a', 'Splito'), tag('b', 'Backend')];
  const add = (id: string, tags: string[], deleted = false) => {
    vault.credentials[id] = { id, versions: [] };
    appendVersion(vault.credentials[id], {
      kind: 'token',
      name: id,
      tags,
      notes: '',
      fields: {},
      files: {},
      env: {},
      ...(deleted ? { deleted } : {}),
    });
  };
  add('one', ['a', 'b']);
  add('two', ['a']);
  add('three', []);
  add('gone', ['a'], true);
  return vault;
}

describe('tags', () => {
  it('counts live credentials per tag', () => {
    const counts = tagCounts(vaultWithCredentials());
    expect(counts.get('a')).toBe(2);
    expect(counts.get('b')).toBe(1);
  });

  it('deletes a tag by appending a version to each credential that had it', () => {
    const vault = vaultWithCredentials();
    const before = vault.credentials.one!.versions.length;
    expect(deleteTag(vault, 'a')).toBe(3);
    expect(vault.tags.map((t) => t.id)).toEqual(['b']);
    expect(currentVersion(vault.credentials.one!).tags).toEqual(['b']);
    expect(vault.credentials.one!.versions).toHaveLength(before + 1);
    // History keeps the tag.
    expect(vault.credentials.one!.versions[0]!.tags).toEqual(['a', 'b']);
    expect(vault.credentials.three!.versions).toHaveLength(1);
    // A deleted credential stays deleted.
    expect(currentVersion(vault.credentials.gone!).deleted).toBe(true);
  });

  it('finds tags by name without case or spaces', () => {
    expect(findTagByName('  splito ', [tag('a', 'Splito')])?.id).toBe('a');
    expect(findTagByName('', [tag('a', '')])).toBeUndefined();
  });

  it('picks the first unused colour, then cycles', () => {
    expect(freeColour([])).toBe(TAG_COLOURS[0]);
    const all = TAG_COLOURS.map((colour, i) => ({ ...tag(String(i)), colour }));
    expect(TAG_COLOURS).toContain(freeColour(all));
    expect(makeTag(' New ', []).name).toBe('New');
  });

  it('adds pending tags, reusing one another device made with the same name', () => {
    const vault = vaultWithCredentials();
    const ids = addPendingTags(vault, [tag('p1', 'splito'), tag('p2', 'Fresh')]);
    expect(ids.get('p1')).toBe('a');
    expect(ids.get('p2')).toBe('p2');
    expect(vault.tags.map((t) => t.name)).toEqual(['Splito', 'Backend', 'Fresh']);
  });
});
