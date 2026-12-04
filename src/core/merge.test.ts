import { describe, expect, it } from 'vitest';

import { appendVersion, currentVersion, hasConflict, heads, rebase } from './merge';
import {
  type Credential,
  type CredentialVersion,
  emptyVault,
  type SlotInfo,
  type Tag,
  type TagColour,
  type VaultDoc,
} from './model';

function version(
  versionId: string,
  parents: string[],
  createdAt: string,
  extra: Partial<CredentialVersion> = {},
): CredentialVersion {
  return {
    versionId,
    parents,
    createdAt,
    kind: 'generic',
    name: versionId,
    tags: [],
    notes: '',
    fields: {},
    files: {},
    env: {},
    ...extra,
  };
}

const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-01T11:00:00.000Z';
const T3 = '2026-12-01T12:00:00.000Z';

function content(name: string) {
  return { kind: 'generic', name, tags: [], notes: '', fields: { v: name }, files: {}, env: {} };
}

describe('heads', () => {
  it('is the single version of a new credential', () => {
    const c: Credential = { id: 'c', versions: [version('a', [], T1)] };
    expect(heads(c).map((v) => v.versionId)).toEqual(['a']);
  });

  it('is the tip of a linear history', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('b', ['a'], T2), version('c', ['b'], T3)],
    };
    expect(heads(c).map((v) => v.versionId)).toEqual(['c']);
    expect(hasConflict(c)).toBe(false);
  });

  it('finds both sides of a fork', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('b', ['a'], T2), version('x', ['a'], T3)],
    };
    expect(heads(c).map((v) => v.versionId)).toEqual(['b', 'x']);
    expect(hasConflict(c)).toBe(true);
  });

  it('collapses back to one head after a merge version', () => {
    const c: Credential = {
      id: 'c',
      versions: [
        version('a', [], T1),
        version('b', ['a'], T2),
        version('x', ['a'], T2),
        version('m', ['b', 'x'], T3),
      ],
    };
    expect(heads(c).map((v) => v.versionId)).toEqual(['m']);
    expect(hasConflict(c)).toBe(false);
  });

  it('treats a deletion as a head like any other version', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('d', ['a'], T2, { deleted: true })],
    };
    expect(currentVersion(c).deleted).toBe(true);
  });
});

describe('currentVersion', () => {
  it('picks the newest head by createdAt', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('z', ['a'], T2), version('b', ['a'], T3)],
    };
    expect(currentVersion(c).versionId).toBe('b');
  });

  it('breaks createdAt ties by versionId, the same on every device', () => {
    const forward: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('m', ['a'], T2), version('p', ['a'], T2)],
    };
    const backward: Credential = { id: 'c', versions: [...forward.versions].toReversed() };
    expect(currentVersion(forward).versionId).toBe('p');
    expect(currentVersion(backward).versionId).toBe('p');
  });

  it('ignores a newer version that is not a head', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T3), version('b', ['a'], T2)],
    };
    expect(currentVersion(c).versionId).toBe('b');
  });

  it('throws for a credential with no versions', () => {
    expect(() => currentVersion({ id: 'c', versions: [] })).toThrow('no versions');
  });
});

describe('appendVersion', () => {
  it('starts an empty credential with no parents', () => {
    const c: Credential = { id: 'c', versions: [] };
    const v = appendVersion(c, content('first'));
    expect(v.parents).toEqual([]);
    expect(c.versions).toEqual([v]);
    expect(v.versionId).toMatch(/^[0-9a-z]{26}$/);
    expect(Number.isNaN(Date.parse(v.createdAt))).toBe(false);
  });

  it('makes the new version from the current head', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('b', ['a'], T2), version('x', ['a'], T3)],
    };
    const v = appendVersion(c, content('edit'));
    expect(v.parents).toEqual(['x']);
    expect(heads(c).map((h) => h.versionId)).toEqual(['b', v.versionId]);
  });

  it('resolves a conflict when given every head as parents', () => {
    const c: Credential = {
      id: 'c',
      versions: [version('a', [], T1), version('b', ['a'], T2), version('x', ['a'], T3)],
    };
    const v = appendVersion(c, content('picked'), ['b', 'x']);
    expect(hasConflict(c)).toBe(false);
    expect(currentVersion(c)).toBe(v);
  });

  it('doesn’t share objects with the content it was given', () => {
    const c: Credential = { id: 'c', versions: [] };
    const input = content('first');
    const v = appendVersion(c, input);
    input.fields.v = 'changed';
    expect(v.fields.v).toBe('first');
  });
});

function vaultWith(changes: Partial<VaultDoc> = {}): VaultDoc {
  return { ...emptyVault(), vaultId: 'vault', savedAt: T1, ...changes };
}

const kind = (id: string) => ({ id, name: id, fields: [] });
const tag = (id: string, name = id, colour: TagColour = 'blue', icon = 'folder'): Tag => ({
  id,
  name,
  icon,
  colour,
});
const slot = (slotId: string, label = slotId): SlotInfo => ({
  slotId,
  type: 'passkey',
  label,
  createdAt: T1,
});

describe('rebase', () => {
  it('returns theirs plus my savedAt when I changed nothing', () => {
    const base = vaultWith();
    const theirs = vaultWith({ tags: [tag('p')], savedAt: T2 });
    const mine = vaultWith({ savedAt: T3 });
    const out = rebase(base, mine, theirs);
    expect(out.tags).toEqual(theirs.tags);
    expect(out.savedAt).toBe(T3);
  });

  it('keeps their identity fields', () => {
    const out = rebase(vaultWith(), vaultWith({ vaultId: 'mine' }), vaultWith({ vaultId: 'v' }));
    expect(out.vaultId).toBe('v');
  });

  it('adds credentials each side created', () => {
    const base = vaultWith();
    const mine = vaultWith({ credentials: { m: { id: 'm', versions: [version('m1', [], T2)] } } });
    const theirs = vaultWith({
      credentials: { t: { id: 't', versions: [version('t1', [], T2)] } },
    });
    const out = rebase(base, mine, theirs);
    expect(Object.keys(out.credentials).toSorted()).toEqual(['m', 't']);
  });

  it('keeps both edits of one credential as two heads', () => {
    const a = version('a', [], T1);
    const base = vaultWith({ credentials: { c: { id: 'c', versions: [a] } } });
    const mine = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('m', ['a'], T3)] } },
    });
    const theirs = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('t', ['a'], T2)] } },
    });
    const c = rebase(base, mine, theirs).credentials.c!;
    expect(c.versions.map((v) => v.versionId)).toEqual(['a', 't', 'm']);
    expect(hasConflict(c)).toBe(true);
    expect(currentVersion(c).versionId).toBe('m');
  });

  it('applies my edit cleanly when they left the credential alone', () => {
    const a = version('a', [], T1);
    const base = vaultWith({ credentials: { c: { id: 'c', versions: [a] } } });
    const mine = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('m', ['a'], T2)] } },
    });
    const theirs = vaultWith({ credentials: { c: { id: 'c', versions: [a] } } });
    const c = rebase(base, mine, theirs).credentials.c!;
    expect(hasConflict(c)).toBe(false);
    expect(currentVersion(c).versionId).toBe('m');
  });

  it('keeps versions oldest first', () => {
    const a = version('a', [], T1);
    const base = vaultWith({ credentials: { c: { id: 'c', versions: [a] } } });
    const mine = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('m', ['a'], T2)] } },
    });
    const theirs = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('t', ['a'], T3)] } },
    });
    const out = rebase(base, mine, theirs).credentials.c!;
    expect(out.versions.map((v) => v.versionId)).toEqual(['a', 'm', 't']);
  });

  it('doesn’t mutate its inputs', () => {
    const a = version('a', [], T1);
    const base = vaultWith({ credentials: { c: { id: 'c', versions: [a] } } });
    const mine = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('m', ['a'], T2)] } },
      tags: [tag('p')],
    });
    const theirs = vaultWith({
      credentials: { c: { id: 'c', versions: [a, version('t', ['a'], T3)] } },
    });
    const before = JSON.stringify([base, mine, theirs]);
    const out = rebase(base, mine, theirs);
    out.credentials.c!.versions.push(version('x', [], T3));
    out.tags[0]!.name = 'changed';
    expect(JSON.stringify([base, mine, theirs])).toBe(before);
  });

  describe('lists', () => {
    it('takes my list when they left it alone', () => {
      const base = vaultWith({ tags: [tag('a'), tag('b')] });
      const mine = vaultWith({ tags: [tag('b'), tag('a', 'A')] });
      const out = rebase(base, mine, base);
      expect(out.tags).toEqual(mine.tags);
    });

    it('unions additions from both sides by id', () => {
      const base = vaultWith({ tags: [tag('a')] });
      const mine = vaultWith({ tags: [tag('a'), tag('m')] });
      const theirs = vaultWith({ tags: [tag('a'), tag('t')] });
      expect(rebase(base, mine, theirs).tags.map((p) => p.id)).toEqual(['a', 't', 'm']);
    });

    it('applies my rename when they changed something else', () => {
      const base = vaultWith({ tags: [tag('a'), tag('b')] });
      const mine = vaultWith({ tags: [tag('a', 'Renamed'), tag('b')] });
      const theirs = vaultWith({ tags: [tag('a'), tag('b', 'b', 'teal')] });
      expect(rebase(base, mine, theirs).tags).toEqual([tag('a', 'Renamed'), tag('b', 'b', 'teal')]);
    });

    it('lets theirs win when both changed the same record', () => {
      const base = vaultWith({ tags: [tag('a')] });
      const mine = vaultWith({ tags: [tag('a', 'Mine')] });
      const theirs = vaultWith({ tags: [tag('a', 'Theirs')] });
      expect(rebase(base, mine, theirs).tags).toEqual([tag('a', 'Theirs')]);
    });

    it('applies my removal when they left the record alone', () => {
      const base = vaultWith({ slots: [slot('k1'), slot('k2')] });
      const mine = vaultWith({ slots: [slot('k1')] });
      const theirs = vaultWith({ slots: [slot('k1'), slot('k2'), slot('k3')] });
      expect(rebase(base, mine, theirs).slots.map((s) => s.slotId)).toEqual(['k1', 'k3']);
    });

    it('applies their removal when I left the record alone', () => {
      const base = vaultWith({ tags: [tag('a'), tag('b')] });
      const mine = vaultWith({ tags: [tag('a'), tag('b'), tag('m')] });
      const theirs = vaultWith({ tags: [tag('a')] });
      expect(rebase(base, mine, theirs).tags.map((p) => p.id)).toEqual(['a', 'm']);
    });

    it('keeps my edit of a record they removed', () => {
      const base = vaultWith({ tags: [tag('a'), tag('b')] });
      const mine = vaultWith({ tags: [tag('a'), tag('b', 'Kept')] });
      const theirs = vaultWith({ tags: [tag('a')] });
      expect(rebase(base, mine, theirs).tags).toEqual([tag('a'), tag('b', 'Kept')]);
    });

    it('drops a record both sides removed', () => {
      const base = vaultWith({ tags: [tag('a'), tag('b')] });
      const mine = vaultWith({ tags: [tag('a'), tag('m')] });
      const theirs = vaultWith({ tags: [tag('a'), tag('t')] });
      expect(rebase(base, mine, theirs).tags.map((p) => p.id)).toEqual(['a', 't', 'm']);
    });

    it('merges custom kinds the same way', () => {
      const base = vaultWith({ customKinds: [kind('a')] });
      const mine = vaultWith({ customKinds: [kind('a'), kind('m')] });
      const theirs = vaultWith({ customKinds: [kind('t')] });
      expect(rebase(base, mine, theirs).customKinds.map((k) => k.id)).toEqual(['t', 'm']);
    });
  });

  describe('settings', () => {
    it('takes my change when they left settings alone', () => {
      const base = vaultWith();
      const mine = vaultWith({ settings: { ...base.settings, autoLockMinutes: 5 } });
      expect(rebase(base, mine, base).settings.autoLockMinutes).toBe(5);
    });

    it('keeps their change when I left settings alone', () => {
      const base = vaultWith();
      const theirs = vaultWith({ settings: { ...base.settings, autoLockMinutes: 60 } });
      expect(rebase(base, base, theirs).settings.autoLockMinutes).toBe(60);
    });

    it('lets theirs win a setting both changed, and keeps my other changes', () => {
      const base = vaultWith();
      const mine = vaultWith({
        settings: { ...base.settings, autoLockMinutes: 5, expiryWarningDays: 7 },
      });
      const theirs = vaultWith({ settings: { ...base.settings, autoLockMinutes: 60 } });
      expect(rebase(base, mine, theirs).settings).toEqual({
        ...base.settings,
        autoLockMinutes: 60,
        expiryWarningDays: 7,
      });
    });
  });

  describe('tags on credentials', () => {
    it('keeps a tag one side added and the other side’s edit as two heads, both carrying their tags', () => {
      const a = version('a', [], T1, { tags: ['p'] });
      const base = vaultWith({ tags: [tag('p')], credentials: { c: { id: 'c', versions: [a] } } });
      const mine = vaultWith({
        tags: [tag('p'), tag('m')],
        credentials: {
          c: { id: 'c', versions: [a, version('m', ['a'], T3, { tags: ['p', 'm'] })] },
        },
      });
      const theirs = vaultWith({
        tags: [tag('p')],
        credentials: { c: { id: 'c', versions: [a, version('t', ['a'], T2, { tags: [] })] } },
      });
      const out = rebase(base, mine, theirs);
      expect(out.tags.map((t) => t.id)).toEqual(['p', 'm']);
      const c = out.credentials.c!;
      expect(heads(c).map((v) => [v.versionId, v.tags])).toEqual([
        ['t', []],
        ['m', ['p', 'm']],
      ]);
    });

    it('takes their deletion of a tag I didn’t touch, leaving my versions’ ids to be ignored', () => {
      const base = vaultWith({ tags: [tag('p'), tag('q')] });
      const mine = vaultWith({
        tags: [tag('p'), tag('q')],
        credentials: { c: { id: 'c', versions: [version('m', [], T2, { tags: ['q'] })] } },
      });
      const theirs = vaultWith({ tags: [tag('p')] });
      const out = rebase(base, mine, theirs);
      expect(out.tags.map((t) => t.id)).toEqual(['p']);
      expect(out.credentials.c!.versions[0]!.tags).toEqual(['q']);
    });

    it('keeps a tag I recoloured when they deleted it, so an edit is never lost', () => {
      const base = vaultWith({ tags: [tag('p'), tag('q')] });
      const mine = vaultWith({ tags: [tag('p'), tag('q', 'q', 'lime')] });
      const theirs = vaultWith({ tags: [tag('p')] });
      expect(rebase(base, mine, theirs).tags).toEqual([tag('p'), tag('q', 'q', 'lime')]);
    });

    it('merges a rename on my side with a new icon on theirs per record: theirs wins the same tag', () => {
      const base = vaultWith({ tags: [tag('p', 'Old')] });
      const mine = vaultWith({ tags: [tag('p', 'New')] });
      const theirs = vaultWith({ tags: [tag('p', 'Old', 'blue', 'rocket')] });
      expect(rebase(base, mine, theirs).tags).toEqual([tag('p', 'Old', 'blue', 'rocket')]);
    });

    it('adds tags each side created, theirs first', () => {
      const base = vaultWith({ tags: [tag('p')] });
      const mine = vaultWith({ tags: [tag('p'), tag('m')] });
      const theirs = vaultWith({ tags: [tag('p'), tag('t')] });
      expect(rebase(base, mine, theirs).tags.map((t) => t.id)).toEqual(['p', 't', 'm']);
    });
  });
});
