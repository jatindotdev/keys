import { describe, expect, it } from 'vitest';

import { warningDaysFor } from './kinds';
import { emptyVault } from './model';
import { attention, rows } from './select';

const secret = () => true;

describe('certificate warning', () => {
  it('counts certificates as expiring 60 days ahead, or later when set', () => {
    expect(warningDaysFor('pkcs12', 30)).toBe(60);
    expect(warningDaysFor('pkcs12', 90)).toBe(90);
    expect(warningDaysFor('token', 30)).toBe(30);
  });

  it('lists a certificate 49 days out, and not a token', () => {
    const vault = emptyVault();
    const now = new Date('2026-12-14T00:00:00Z');
    for (const [id, kind] of [
      ['cert', 'pkcs12'],
      ['token', 'token'],
    ] as const) {
      vault.credentials[id] = {
        id,
        versions: [
          {
            versionId: id,
            parents: [],
            createdAt: now.toISOString(),
            kind,
            name: id,
            tags: [],
            notes: '',
            fields: {},
            files: {},
            env: {},
            expiresAt: '2027-02-01T00:00:00.000Z',
          },
        ],
      };
    }
    const found = rows(vault, { view: 'expiring', warningDays: 30 }, now, secret);
    expect(found.map((r) => r.current.name)).toEqual(['cert']);
    expect(attention(vault, now, secret).expiring).toBe(1);
  });
});
