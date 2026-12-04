import { describe, expect, it } from 'vitest';

import { decodeVault, VaultFormatError } from '@/vault/session';

import { appendVersion, currentVersion, rebase } from './merge';
import {
  colourForName,
  LABEL_TAG_ICON,
  LABEL_TAG_PREFIX,
  nearestColour,
  PROJECT_TAG_ICON,
  upgradeVault,
} from './migrate';
import { TAG_COLOURS, VAULT_FORMAT, type VaultDoc } from './model';

const T1 = '2026-11-01T10:00:00.000Z';
const T2 = '2026-11-02T10:00:00.000Z';
const T3 = '2026-11-03T10:00:00.000Z';

/** A format 1 version, as an older build saved it. */
function v1(
  versionId: string,
  parents: string[],
  createdAt: string,
  extra: { project?: string; labels?: string[]; name?: string } = {},
) {
  return {
    versionId,
    parents,
    createdAt,
    kind: 'token',
    name: extra.name ?? versionId,
    ...(extra.project ? { project: extra.project } : {}),
    labels: extra.labels ?? [],
    notes: '',
    fields: { value: 'secret' },
    files: {},
    env: {},
  };
}

/** A format 1 document with two projects and some labelled history. */
function formatOne(): Record<string, unknown> {
  return {
    format: 1,
    vaultId: 'vault',
    savedAt: T3,
    projects: [
      { id: 'p-splito', name: 'Splito', hue: 145 },
      { id: 'p-nidus', name: 'Nidus Labs', hue: 25 },
    ],
    credentials: {
      stripe: {
        id: 'stripe',
        versions: [
          v1('s1', [], T1, { labels: ['ci'] }),
          v1('s2', ['s1'], T2, { project: 'p-splito', labels: ['ci', 'Payments'] }),
          v1('s3', ['s2'], T3, { project: 'p-nidus', labels: ['CI', ' payments ', ''] }),
        ],
      },
      old: {
        id: 'old',
        versions: [v1('o1', [], T1, { project: 'p-gone', labels: ['splito'] })],
      },
    },
    customKinds: [],
    slots: [],
    settings: { autoLockMinutes: 15, clipboardClearSeconds: 30, expiryWarningDays: 30 },
  };
}

const encode = (doc: unknown) => new TextEncoder().encode(JSON.stringify(doc));

describe('upgradeVault from format 1', () => {
  it('turns each project into a tag with the same id and name, the folder icon and the nearest colour', () => {
    const out = upgradeVault(formatOne());
    expect(out.format).toBe(VAULT_FORMAT);
    expect(out.tags.slice(0, 2)).toEqual([
      { id: 'p-splito', name: 'Splito', icon: PROJECT_TAG_ICON, colour: 'green' },
      { id: 'p-nidus', name: 'Nidus Labs', icon: PROJECT_TAG_ICON, colour: 'magenta' },
    ]);
    expect('projects' in out).toBe(false);
  });

  it('turns each distinct label into one tag, keeping the first spelling', () => {
    const out = upgradeVault(formatOne());
    expect(out.tags.slice(2)).toEqual([
      {
        id: `${LABEL_TAG_PREFIX}ci`,
        name: 'ci',
        icon: LABEL_TAG_ICON,
        colour: colourForName('ci'),
      },
      {
        id: `${LABEL_TAG_PREFIX}payments`,
        name: 'Payments',
        icon: LABEL_TAG_ICON,
        colour: colourForName('payments'),
      },
    ]);
  });

  it('gives every version tags, project first, without repeats or blanks, and drops the old fields', () => {
    const out = upgradeVault(formatOne());
    const tags = out.credentials.stripe!.versions.map((v) => v.tags);
    expect(tags).toEqual([
      ['label:ci'],
      ['p-splito', 'label:ci', 'label:payments'],
      ['p-nidus', 'label:ci', 'label:payments'],
    ]);
    for (const v of out.credentials.stripe!.versions) {
      expect(v).not.toHaveProperty('project');
      expect(v).not.toHaveProperty('labels');
    }
    const saved = JSON.stringify(out);
    expect(saved).not.toContain('"project"');
    expect(saved).not.toContain('"labels"');
  });

  it('keeps everything else about a version as it was', () => {
    const before = formatOne();
    const out = upgradeVault(before);
    const s2 = out.credentials.stripe!.versions[1]!;
    expect(s2).toMatchObject({
      versionId: 's2',
      parents: ['s1'],
      createdAt: T2,
      kind: 'token',
      fields: { value: 'secret' },
    });
    expect(currentVersion(out.credentials.stripe!).versionId).toBe('s3');
  });

  it('joins a label spelled like a project to that project’s tag', () => {
    const out = upgradeVault(formatOne());
    expect(out.credentials.old!.versions[0]!.tags).toEqual(['p-gone', 'p-splito']);
    expect(out.tags.filter((t) => t.name.toLowerCase() === 'splito')).toHaveLength(1);
  });

  it('keeps a deleted project’s id so history can still name it', () => {
    const out = upgradeVault(formatOne());
    expect(out.credentials.old!.versions[0]!.tags).toContain('p-gone');
    expect(out.tags.some((t) => t.id === 'p-gone')).toBe(false);
  });

  it('is lossless: every project and label is reachable from the new tags', () => {
    const before = formatOne();
    const out = upgradeVault(before);
    const names = new Map(out.tags.map((t) => [t.id, t.name.toLowerCase()]));
    const legacy = (before.credentials as Record<string, { versions: ReturnType<typeof v1>[] }>)
      .stripe!.versions;
    out.credentials.stripe!.versions.forEach((v, i) => {
      const old = legacy[i]!;
      const got = new Set(v.tags.map((id) => names.get(id) ?? id));
      const wanted = [
        ...(old.project ? [old.project] : []),
        ...old.labels.map((l) => l.trim().toLowerCase()).filter(Boolean),
      ];
      expect(wanted.filter((w) => !got.has(w) && !v.tags.includes(w))).toEqual([]);
    });
  });

  it('is deterministic, idempotent and leaves its input alone', () => {
    const input = formatOne();
    const snapshot = JSON.stringify(input);
    const a = upgradeVault(input);
    const b = upgradeVault(formatOne());
    expect(a).toEqual(b);
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(upgradeVault(a as unknown as Record<string, unknown>)).toEqual(a);
  });
});

describe('upgradeVault on format 2', () => {
  it('passes tags through and fills a missing list', () => {
    const doc = {
      format: 2,
      vaultId: 'v',
      savedAt: T1,
      tags: [{ id: 't', name: 'Work', icon: 'rocket', colour: 'sky' }],
      credentials: {
        c: { id: 'c', versions: [{ ...v1('a', [], T1), labels: undefined, tags: ['t'] }] },
        d: { id: 'd', versions: [{ ...v1('b', [], T1), labels: undefined }] },
      },
      customKinds: [],
      slots: [],
      settings: { autoLockMinutes: 15, clipboardClearSeconds: 30, expiryWarningDays: 30 },
    };
    const out = upgradeVault(doc);
    expect(out.tags).toEqual(doc.tags);
    expect(out.credentials.c!.versions[0]!.tags).toEqual(['t']);
    expect(out.credentials.d!.versions[0]!.tags).toEqual([]);
  });

  it('reads a colour this build doesn’t know as slate', () => {
    const out = upgradeVault({
      format: 2,
      tags: [{ id: 't', name: 'x', icon: 'folder', colour: 'chartreuse' }],
      credentials: {},
      settings: {},
    });
    expect(out.tags[0]!.colour).toBe('slate');
  });
});

describe('colours', () => {
  it('maps old project hues to the nearest tag colour, never slate', () => {
    expect(nearestColour(25)).toBe('magenta');
    expect(nearestColour(60)).toBe('lime');
    expect(nearestColour(95)).toBe('lime');
    expect(nearestColour(145)).toBe('green');
    expect(nearestColour(185)).toBe('teal');
    expect(nearestColour(230)).toBe('sky');
    expect(nearestColour(270)).toBe('indigo');
    expect(nearestColour(310)).toBe('purple');
    expect(nearestColour(350)).toBe('magenta');
    expect(nearestColour(-10)).toBe('magenta');
    expect(nearestColour(720 + 150)).toBe('green');
  });

  it('picks a label colour from its name, the same for any case', () => {
    expect(colourForName('Payments')).toBe(colourForName('payments'));
    expect(TAG_COLOURS).toContain(colourForName('anything'));
  });
});

describe('decodeVault', () => {
  it('upgrades a format 1 document on read', () => {
    const out = decodeVault(encode(formatOne()));
    expect(out.format).toBe(VAULT_FORMAT);
    expect(out.tags.length).toBeGreaterThan(0);
  });

  it('refuses a newer format instead of dropping what it can’t read', () => {
    expect(() => decodeVault(encode({ ...formatOne(), format: VAULT_FORMAT + 1 }))).toThrow(
      VaultFormatError,
    );
  });
});

describe('two devices upgrading the same format 1 vault', () => {
  it('rebase finds the same tags on both sides, with no duplicates', () => {
    const base = upgradeVault(formatOne());
    // Each device upgrades on its own and makes a different edit.
    const mine = upgradeVault(formatOne());
    const {
      versionId: _a,
      parents: _b,
      createdAt: _c,
      ...rest
    } = currentVersion(mine.credentials.stripe!);
    appendVersion(mine.credentials.stripe!, { ...rest, tags: ['p-splito'] });
    const theirs: VaultDoc = upgradeVault(formatOne());
    theirs.tags.push({ id: 'new', name: 'New', icon: 'rocket', colour: 'blue' });
    const out = rebase(base, mine, theirs);
    const ids = out.tags.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('new');
    expect(currentVersion(out.credentials.stripe!).tags).toEqual(['p-splito']);
    // History came through once, upgraded the same way on both sides.
    expect(out.credentials.stripe!.versions).toHaveLength(4);
  });
});
