import { describe, expect, it } from 'vitest';

import { currentVersion, hasConflict } from '@/core/merge';
import { VAULT_FORMAT, type VaultDoc } from '@/core/model';

import { vaultKey } from '../../shared/objects';
import { ageOps } from './age-ops';
import { decodeVault, Session, VaultFormatError } from './session';
import { CiphertextCache, ConflictError } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

/**
 * The format 1 to 2 upgrade on a realistic vault, end to end: a format 1 document as the
 * shipped build wrote it (projects, labels, deleted credentials, edits in two places, long
 * histories, files, custom kinds), stored encrypted, opened by this build, edited and saved.
 * Nothing may be lost, and a device still on the format 1 build must stop rather than save.
 */

const RECOVERY_KEY_ITEM = { recoveryLogN: TEST_SCRYPT_LOG_N };
let db = 0;

function device(storage: MemoryStorage) {
  return new Session({
    storage,
    cache: new CiphertextCache(`upgrade-test-${db++}`),
    crypto: ageOps,
    passkeys: new FakePasskeys(),
    rpId: 'localhost',
    host: new FakeHost(),
    ...RECOVERY_KEY_ITEM,
  });
}

const day = (n: number) => new Date(Date.UTC(2026, 9, 1 + n)).toISOString();
const file = (id: string, size: number, type?: string) =>
  type ? { id, size, type } : { id, size };

interface V1 {
  versionId: string;
  parents: string[];
  createdAt: string;
  kind: string;
  name: string;
  project?: string;
  labels: string[];
  notes: string;
  fields: Record<string, string>;
  files: Record<string, { id: string; size: number; type?: string }>;
  env: Record<string, string>;
  [key: string]: unknown;
}

const v = (
  versionId: string,
  parents: string[],
  n: number,
  rest: Partial<V1> & Pick<V1, 'kind' | 'name'>,
): V1 => ({
  versionId,
  parents,
  createdAt: day(n),
  labels: [],
  notes: '',
  fields: {},
  files: {},
  env: {},
  ...rest,
});

/** A format 1 vault shaped like a real one after months of use. */
function realisticFormatOne(vaultId: string, slots: unknown[]): Record<string, unknown> {
  const keystore = {
    kind: 'android.keystore',
    name: 'Splito upload key',
    environment: 'production',
    fields: { store_password: 'sp', key_alias: 'upload', key_password: 'kp', format: 'JKS' },
    files: { 'upload.jks': file('f-jks', 2710, 'application/octet-stream') },
    expiresAt: day(9000),
    expiresSource: 'certificate',
    importedFrom: 'splito/android/upload.jks',
  };
  return {
    format: 1,
    vaultId,
    savedAt: day(60),
    projects: [
      { id: 'p-splito', name: 'Splito', hue: 145 },
      { id: 'p-nidus', name: 'Nidus Labs', hue: 25 },
      { id: 'p-client', name: 'Acme Client', hue: 230 },
    ],
    credentials: {
      keystore: {
        id: 'keystore',
        versions: [
          v('k1', [], 1, { ...keystore, labels: ['android'] }),
          v('k2', ['k1'], 5, { ...keystore, project: 'p-splito', labels: ['android', 'Release'] }),
          v('k3', ['k2'], 9, {
            ...keystore,
            project: 'p-splito',
            labels: ['Android', 'release', 'ci'],
            notes: 'Play upload key',
          }),
        ],
      },
      stripe: {
        id: 'stripe',
        versions: [
          v('s1', [], 2, {
            kind: 'token',
            name: 'Stripe live',
            provider: 'stripe',
            providerCredential: 'secret-key',
            fields: { value: 'sk_live_x' },
            env: { value: 'STRIPE_SECRET_KEY' },
            project: 'p-nidus',
            labels: ['payments'],
            rotateEveryDays: 90,
          }),
          v('s2', ['s1'], 20, {
            kind: 'token',
            name: 'Stripe live',
            provider: 'stripe',
            providerCredential: 'secret-key',
            fields: { value: 'sk_live_y' },
            env: { value: 'STRIPE_SECRET_KEY' },
            project: 'p-client',
            labels: ['payments', 'Splito'],
            rotateEveryDays: 90,
          }),
        ],
      },
      ssh: {
        id: 'ssh',
        versions: [
          v('h1', [], 3, {
            kind: 'ssh.key',
            name: 'Build box',
            fields: { passphrase: 'pp', fingerprint: 'SHA256:abc' },
            files: { id_ed25519: file('f-ssh', 411), 'id_ed25519.pub': file('f-pub', 98) },
          }),
        ],
      },
      gone: {
        id: 'gone',
        versions: [
          v('g1', [], 4, { kind: 'login', name: 'Old admin', project: 'p-deleted', labels: ['x'] }),
          v('g2', ['g1'], 30, {
            kind: 'login',
            name: 'Old admin',
            project: 'p-deleted',
            labels: ['x'],
            deleted: true,
          }),
        ],
      },
      conflict: {
        id: 'conflict',
        versions: [
          v('c1', [], 6, {
            kind: 'database.url',
            name: 'Main db',
            fields: { url: 'postgres://a' },
          }),
          v('c2', ['c1'], 40, {
            kind: 'database.url',
            name: 'Main db',
            fields: { url: 'postgres://b' },
            project: 'p-splito',
          }),
          v('c3', ['c1'], 41, {
            kind: 'database.url',
            name: 'Main db (laptop)',
            fields: { url: 'postgres://c' },
            labels: ['db'],
          }),
        ],
      },
      env: {
        id: 'env',
        versions: [
          v('e1', [], 7, {
            kind: 'env.bundle',
            name: 'Splito staging .env',
            environment: 'staging',
            fields: { API_URL: 'https://x', SECRET: 's' },
            project: 'p-splito',
          }),
        ],
      },
      custom: {
        id: 'custom',
        versions: [
          v('u1', [], 8, {
            kind: 'custom:ck',
            name: 'Partner drop',
            fields: { account: '42', secret: 'z' },
            files: { 'readme.txt': file('f-readme', 12, 'text/plain') },
            labels: ['  ', 'partners'],
          }),
        ],
      },
    },
    customKinds: [
      {
        id: 'ck',
        name: 'Partner',
        fields: [
          { key: 'account', label: 'Account', secret: false },
          { key: 'secret', label: 'Secret', secret: true },
        ],
      },
    ],
    slots,
    settings: { autoLockMinutes: 5, clipboardClearSeconds: 60, expiryWarningDays: 14 },
  };
}

/** Everything a version holds apart from where it's filed. */
function content(version: Record<string, unknown>) {
  const { project: _p, labels: _l, tags: _t, ...rest } = version;
  return rest;
}

/** The decode check of the shipped format 1 build (commit 28ac8c1, `src/vault/session.ts`), verbatim in effect. */
function formatOneBuildDecode(bytes: Uint8Array): unknown {
  const FORMAT_ONE = 1;
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  const isDoc =
    typeof value === 'object' &&
    value !== null &&
    'format' in value &&
    value.format === FORMAT_ONE &&
    'credentials' in value &&
    typeof value.credentials === 'object' &&
    'settings' in value &&
    typeof value.settings === 'object';
  if (isDoc) return value;
  const format =
    typeof value === 'object' && value !== null && 'format' in value ? value.format : undefined;
  if (typeof format === 'number' && format > FORMAT_ONE) throw new VaultFormatError();
  throw new Error('The vault couldn’t be read.');
}

async function storedFormatOne() {
  const storage = new MemoryStorage();
  const first = device(storage);
  await first.start();
  const { recoveryKey } = await first.setup('MacBook');
  const identity = await ageOps.unwrapWithPassphrase(
    recoveryKey,
    storage.objects.get('keys/recovery.age')!.bytes,
  );
  const recipient = await ageOps.recipientOf(identity);
  const created = first.getSnapshot().vault!;
  const legacy = realisticFormatOne(created.vaultId, created.slots);
  // The shipped build saved this as the next version.
  const bytes = await ageOps.encrypt(recipient, new TextEncoder().encode(JSON.stringify(legacy)));
  await storage.put(vaultKey(2), bytes);
  return { storage, recoveryKey, identity, legacy };
}

describe('upgrading a real format 1 vault', () => {
  it('opens it with every credential, version, field, file and filing intact', async () => {
    const { storage, recoveryKey, legacy } = await storedFormatOne();
    const session = device(storage);
    await session.start();
    await session.unlockWithRecovery(recoveryKey);
    const vault = session.getSnapshot().vault!;
    expect(vault.format).toBe(VAULT_FORMAT);

    const old = legacy.credentials as Record<string, { id: string; versions: V1[] }>;
    expect(Object.keys(vault.credentials).toSorted()).toEqual(Object.keys(old).toSorted());
    const tagName = new Map(vault.tags.map((t) => [t.id, t.name.trim().toLowerCase()]));
    const projectName = new Map(
      (legacy.projects as { id: string; name: string }[]).map((p) => [p.id, p.name.toLowerCase()]),
    );

    for (const [id, before] of Object.entries(old)) {
      const after = vault.credentials[id]!;
      expect(after.versions.map((x) => x.versionId)).toEqual(
        before.versions.map((x) => x.versionId),
      );
      before.versions.forEach((was, i) => {
        const now = after.versions[i]! as unknown as Record<string, unknown>;
        // Every field, file ref, env name, date, flag and parent link, unchanged.
        expect(content(now)).toEqual(content(was));
        // Filing: the project and every non-blank label, as tags.
        const filed = new Set(
          (now.tags as string[]).map((t) => tagName.get(t) ?? projectName.get(t) ?? t),
        );
        const wanted = [
          ...(was.project ? [projectName.get(was.project) ?? was.project] : []),
          ...was.labels.map((l) => l.trim().toLowerCase()).filter(Boolean),
        ];
        for (const name of wanted) expect(filed, `${id} ${was.versionId} ${name}`).toContain(name);
        expect(now).not.toHaveProperty('project');
        expect(now).not.toHaveProperty('labels');
      });
      expect(currentVersion(after).versionId).toBe(
        currentVersion(before as unknown as VaultDoc['credentials'][string]).versionId,
      );
      expect(hasConflict(after)).toBe(
        hasConflict(before as unknown as VaultDoc['credentials'][string]),
      );
    }

    // Every project kept its id and name; labels became tags once each.
    expect(vault.tags.filter((t) => t.id.startsWith('p-')).map((t) => t.name)).toEqual([
      'Splito',
      'Nidus Labs',
      'Acme Client',
    ]);
    expect(vault.tags.map((t) => t.name.toLowerCase()).toSorted()).toEqual(
      [
        'acme client',
        'android',
        'ci',
        'db',
        'nidus labs',
        'partners',
        'payments',
        'release',
        'splito',
        'x',
      ].toSorted(),
    );
    // A deleted credential is still deleted, and its deleted project still named in history.
    expect(currentVersion(vault.credentials.gone!).deleted).toBe(true);
    expect(vault.credentials.gone!.versions[0]!.tags).toContain('p-deleted');
    expect(vault.customKinds).toEqual(legacy.customKinds);
    expect(vault.settings).toEqual(legacy.settings);
    expect(vault.slots).toEqual(legacy.slots);
  });

  it('saves the next version in the new shape only, still with everything', async () => {
    const { storage, recoveryKey, identity } = await storedFormatOne();
    const session = device(storage);
    await session.start();
    await session.unlockWithRecovery(recoveryKey);
    const before = session.getSnapshot().vault!;
    await session.save((draft) => {
      draft.tags.push({ id: 'new', name: 'Work', icon: 'briefcase', colour: 'sky' });
    });
    const saved = JSON.parse(
      new TextDecoder().decode(
        await ageOps.decrypt(identity, storage.objects.get(vaultKey(3))!.bytes),
      ),
    ) as VaultDoc & { projects?: unknown };
    expect(saved.format).toBe(VAULT_FORMAT);
    expect(saved).not.toHaveProperty('projects');
    const text = JSON.stringify(saved.credentials);
    expect(text).not.toContain('"project"');
    expect(text).not.toContain('"labels"');
    expect(saved.credentials).toEqual(before.credentials);
    expect(saved.tags).toEqual([
      ...before.tags,
      { id: 'new', name: 'Work', icon: 'briefcase', colour: 'sky' },
    ]);
    // History stays readable: the old format 1 versions are still in the bucket, untouched.
    expect(storage.objects.has(vaultKey(2))).toBe(true);
  });

  it('stops a device still on the format 1 build instead of letting it overwrite', async () => {
    const { storage, recoveryKey, identity } = await storedFormatOne();
    const session = device(storage);
    await session.start();
    await session.unlockWithRecovery(recoveryKey);
    await session.save((draft) => {
      draft.settings.autoLockMinutes = 15;
    });

    // The old build had version 2 open and saves its edit as version 3: the bucket
    // creates objects only, so that write fails...
    const recipient = await ageOps.recipientOf(identity);
    const oldEdit = await ageOps.encrypt(recipient, new TextEncoder().encode('{}'));
    await expect(storage.put(vaultKey(3), oldEdit)).rejects.toThrow(ConflictError);
    // ...and on its retry it reads the newest version, which its decode refuses.
    const newest = await ageOps.decrypt(identity, storage.objects.get(vaultKey(3))!.bytes);
    expect(() => formatOneBuildDecode(newest)).toThrow(VaultFormatError);
    expect(() => formatOneBuildDecode(newest)).toThrow(
      'This vault was saved by a newer version of Keys. Reload to update.',
    );
    // This build reads its own output, and a format it doesn't know yet the same way.
    expect(decodeVault(newest).format).toBe(VAULT_FORMAT);
    const future = JSON.stringify({ ...JSON.parse(new TextDecoder().decode(newest)), format: 3 });
    expect(() => decodeVault(new TextEncoder().encode(future))).toThrow(VaultFormatError);
  });
});
