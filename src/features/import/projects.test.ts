import { describe, expect, it } from 'vitest';

import {
  BY_FOLDER,
  folderDefaults,
  folderOf,
  groupByFolder,
  matchProject,
  newChoice,
  NO_CHOICES,
  NO_PROJECT,
  pendingInUse,
  rowChoice,
  titleFromFolder,
  type ProjectChoices,
} from './projects';

const HUES = [25, 60, 95, 145];
const projects = [
  { id: 'p-splito', name: 'Splito', hue: 25 },
  { id: 'p-nidus', name: 'Nidus Labs', hue: 60 },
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
    expect(matchProject('work/SPLITO', projects)?.id).toBe('p-splito');
    expect(matchProject('nidus-labs', projects)?.id).toBe('p-nidus');
    expect(matchProject('x/nidus_labs', projects)?.id).toBe('p-nidus');
    expect(matchProject('splito/drop', projects)).toBeUndefined();
    expect(matchProject('', projects)).toBeUndefined();
  });

  it('title-cases a folder name', () => {
    expect(titleFromFolder('creds/my-app_api')).toBe('My App Api');
  });
});

describe('folder defaults and shared new projects', () => {
  it('starts matched folders on their project and others on a new one', () => {
    const { defaults, pending } = folderDefaults(['splito', 'creds/acme', ''], projects, HUES);
    expect(defaults).toEqual({
      splito: 'p-splito',
      'creds/acme': newChoice('acme'),
      '': NO_PROJECT,
    });
    // The first hue no existing project uses.
    expect(pending).toEqual([{ key: 'acme', name: 'Acme', hue: 95 }]);
  });

  it('shares one new project between folders with the same name', () => {
    const { defaults, pending } = folderDefaults(
      ['a/acme-web', 'b/Acme_Web', 'c/other'],
      projects,
      HUES,
    );
    expect(defaults['a/acme-web']).toBe(defaults['b/Acme_Web']);
    expect(pending.map((p) => [p.name, p.hue])).toEqual([
      ['Acme Web', 95],
      ['Other', 145],
    ]);
  });

  it('keeps only the new projects something uses', () => {
    const { pending } = folderDefaults(['acme', 'other'], projects, HUES);
    expect(pendingInUse(pending, ['p-splito', newChoice('other'), NO_PROJECT])).toEqual([
      pending[1],
    ]);
  });
});

describe('precedence', () => {
  const defaults = { splito: 'p-splito', acme: newChoice('acme') };

  it('uses the folder default until anything is chosen', () => {
    expect(rowChoice('r1', 'splito', NO_CHOICES, defaults)).toBe('p-splito');
    expect(rowChoice('r2', 'acme', NO_CHOICES, defaults)).toBe(newChoice('acme'));
  });

  it('puts a hand-picked row over its folder, and a hand-picked folder over the top picker', () => {
    const choices: ProjectChoices = {
      top: 'p-nidus',
      groups: { acme: NO_PROJECT },
      rows: { r1: 'p-splito' },
    };
    expect(rowChoice('r1', 'acme', choices, defaults)).toBe('p-splito');
    expect(rowChoice('r2', 'acme', choices, defaults)).toBe(NO_PROJECT);
    expect(rowChoice('r3', 'splito', choices, defaults)).toBe('p-nidus');
  });

  it('goes back to folder defaults when the top picker returns to By folder', () => {
    const choices: ProjectChoices = { top: BY_FOLDER, groups: {}, rows: {} };
    expect(rowChoice('r3', 'splito', choices, defaults)).toBe('p-splito');
  });
});
