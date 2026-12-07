import { describe, expect, it } from 'vitest';

import type { Tag } from '@/core/model';

import {
  folderDefaults,
  folderOf,
  groupByFolder,
  matchTag,
  newTagsInUse,
  NO_CHOICES,
  rowChoice,
  sameTags,
  suggestedId,
  titleFromFolder,
  type TagChoices,
} from './folder-tags';

const tags: Tag[] = [
  { id: 't-splito', name: 'Splito', icon: 'folder', colour: 'lime' },
  { id: 't-nidus', name: 'Nidus Labs', icon: 'folder', colour: 'green' },
];

describe('folder grouping', () => {
  it('groups by directory in first-seen order, loose files and pasted text together', () => {
    const sources = [
      'splito/AuthKey.p8',
      'Pasted text',
      'creds/drop/id_ed25519',
      'splito/play.json',
      'github-token.txt',
    ];
    const groups = groupByFolder(sources, (s) => s);
    expect(groups.map((g) => [g.folder, g.items.length])).toEqual([
      ['splito', 2],
      ['', 2],
      ['creds/drop', 1],
    ]);
  });

  it('reads the directory of a path', () => {
    expect(folderOf('a/b/c.key')).toBe('a/b');
    expect(folderOf('c.key')).toBe('');
  });
});

describe('name matching', () => {
  it('matches the last segment ignoring case, spaces, dashes and underscores', () => {
    expect(matchTag('work/SPLITO', tags)?.id).toBe('t-splito');
    expect(matchTag('nidus-labs', tags)?.id).toBe('t-nidus');
    expect(matchTag('x/nidus_labs', tags)?.id).toBe('t-nidus');
    expect(matchTag('splito/drop', tags)).toBeUndefined();
    expect(matchTag('', tags)).toBeUndefined();
  });

  it('title-cases a folder name', () => {
    expect(titleFromFolder('creds/my-app_api')).toBe('My App Api');
  });
});

describe('folder defaults and suggested tags', () => {
  it('starts matched folders on their tag and others on a suggested new one', () => {
    const { defaults, suggested } = folderDefaults(['splito', 'creds/acme', ''], tags);
    expect(defaults).toEqual({ splito: ['t-splito'], 'creds/acme': [suggestedId('acme')], '': [] });
    // The first colour no existing tag uses.
    expect(suggested).toEqual([
      { id: suggestedId('acme'), name: 'Acme', icon: 'folder', colour: 'emerald' },
    ]);
  });

  it('shares one suggestion between folders with the same name, each with its own colour', () => {
    const { defaults, suggested } = folderDefaults(['a/acme-web', 'b/Acme_Web', 'c/other'], tags);
    expect(defaults['a/acme-web']).toEqual(defaults['b/Acme_Web']);
    expect(suggested.map((t) => [t.name, t.colour])).toEqual([
      ['Acme Web', 'emerald'],
      ['Other', 'teal'],
    ]);
  });

  it('keeps only the new tags something uses', () => {
    const { suggested } = folderDefaults(['acme', 'other'], tags);
    expect(newTagsInUse(suggested, [['t-splito'], [suggestedId('other')], []])).toEqual([
      suggested[1],
    ]);
  });
});

describe('precedence', () => {
  const defaults = { splito: ['t-splito'], acme: [suggestedId('acme')] };

  it('uses the folder default until anything is chosen', () => {
    expect(rowChoice('r1', 'splito', NO_CHOICES, defaults)).toEqual(['t-splito']);
    expect(rowChoice('r2', 'acme', NO_CHOICES, defaults)).toEqual([suggestedId('acme')]);
  });

  it('puts a hand-picked row over its folder, and a hand-picked folder over the top picker', () => {
    const choices: TagChoices = {
      top: ['t-nidus'],
      groups: { acme: [] },
      rows: { r1: ['t-splito', 't-nidus'] },
    };
    expect(rowChoice('r1', 'acme', choices, defaults)).toEqual(['t-splito', 't-nidus']);
    expect(rowChoice('r2', 'acme', choices, defaults)).toEqual([]);
    expect(rowChoice('r3', 'splito', choices, defaults)).toEqual(['t-nidus']);
  });

  it('goes back to folder defaults when the top picker is reset', () => {
    expect(rowChoice('r3', 'splito', { groups: {}, rows: {} }, defaults)).toEqual(['t-splito']);
  });

  it('compares choices as sets', () => {
    expect(sameTags(['a', 'b'], ['b', 'a'])).toBe(true);
    expect(sameTags(['a'], ['a', 'b'])).toBe(false);
  });
});
