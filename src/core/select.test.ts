import { describe, expect, it } from 'vitest';

import { appendVersion } from './merge';
import { emptyVault, newId, type Credential, type CredentialVersion, type VaultDoc } from './model';
import { attention, calendarDaysFrom, lastChanged, rows } from './select';

const NOW = new Date('2026-12-04T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

const secretKeys = (_kind: string, key: string) => key === 'value';

function version(
  over: Partial<CredentialVersion>,
): Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt'> {
  return {
    kind: 'token',
    name: 'Token',
    labels: [],
    notes: '',
    fields: { value: 'a' },
    files: {},
    env: {},
    ...over,
  };
}

function add(vault: VaultDoc, over: Partial<CredentialVersion>): Credential {
  const credential: Credential = { id: newId(), versions: [] };
  appendVersion(credential, version(over));
  vault.credentials[credential.id] = credential;
  return credential;
}

const base = { view: 'all' as const, warningDays: 30 };

describe('rows', () => {
  it('sorts by name and hides deleted credentials outside Recently deleted', () => {
    const vault = emptyVault();
    add(vault, { name: 'beta' });
    add(vault, { name: 'Alpha' });
    add(vault, { name: 'gone', deleted: true });
    expect(rows(vault, base, NOW, secretKeys).map((r) => r.current.name)).toEqual([
      'Alpha',
      'beta',
    ]);
    expect(
      rows(vault, { ...base, view: 'deleted' }, NOW, secretKeys).map((r) => r.current.name),
    ).toEqual(['gone']);
  });

  it('matches every search word, never secret values', () => {
    const vault = emptyVault();
    add(vault, { name: 'Stripe live', provider: 'stripe', fields: { value: 'sk_live_secret' } });
    add(vault, { name: 'Sentry', env: { value: 'SENTRY_AUTH_TOKEN' } });
    expect(rows(vault, { ...base, query: 'stripe live' }, NOW, secretKeys)).toHaveLength(1);
    expect(rows(vault, { ...base, query: 'sk_live' }, NOW, secretKeys)).toHaveLength(0);
    expect(rows(vault, { ...base, query: 'sentry_auth' }, NOW, secretKeys)).toHaveLength(1);
  });

  it('lists what expires within the warning window, most urgent first', () => {
    const vault = emptyVault();
    add(vault, { name: 'later', expiresAt: new Date(NOW.getTime() + 20 * DAY).toISOString() });
    add(vault, { name: 'expired', expiresAt: new Date(NOW.getTime() - 2 * DAY).toISOString() });
    add(vault, { name: 'far', expiresAt: new Date(NOW.getTime() + 200 * DAY).toISOString() });
    const names = rows(vault, { ...base, view: 'expiring' }, NOW, secretKeys).map(
      (r) => r.current.name,
    );
    expect(names).toEqual(['expired', 'later']);
    expect(attention(vault, NOW, secretKeys)).toMatchObject({ expiring: 1, expired: 1 });
  });

  it('filters by project and environment', () => {
    const vault = emptyVault();
    add(vault, { name: 'a', project: 'p1', environment: 'production' });
    add(vault, { name: 'b', project: 'p1', environment: 'development' });
    add(vault, { name: 'c', project: 'p2', environment: 'production' });
    expect(
      rows(vault, { ...base, project: 'p1', environment: 'production' }, NOW, secretKeys).map(
        (r) => r.current.name,
      ),
    ).toEqual(['a']);
  });
});

describe('lastChanged', () => {
  it('ignores edits that leave secret values alone', () => {
    const vault = emptyVault();
    const credential = add(vault, { fields: { value: 'one' } });
    appendVersion(credential, version({ fields: { value: 'two' } }));
    const changed = credential.versions.at(-1)?.createdAt;
    appendVersion(credential, version({ fields: { value: 'two' }, notes: 'renamed' }));
    expect(lastChanged(credential, (key) => key === 'value')).toBe(changed);
  });
});

describe('calendarDaysFrom', () => {
  it('counts calendar days, not 24-hour spans', () => {
    const now = new Date(2026, 11, 4, 9, 0).getTime();
    expect(calendarDaysFrom(now, new Date(2026, 11, 4, 8, 59).toISOString())).toBe(0);
    expect(calendarDaysFrom(now, new Date(2026, 11, 3, 23, 0).toISOString())).toBe(-1);
    expect(calendarDaysFrom(now, new Date(2026, 11, 24, 1, 0).toISOString())).toBe(20);
  });
});
