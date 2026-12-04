/**
 * Dev-only worst-case vaults for stress-testing the UI (the break-ui pass). They replace the
 * open vault at `useVault()`, the one boundary every screen reads from, so each screen meets
 * them exactly as it would meet real data. Nothing here is saved: the real vault underneath
 * stays as it was, and an edit made while a fixture shows goes to the real vault.
 *
 * Only reached behind `import.meta.env.DEV`, so production builds drop this file.
 * The values are plausible, not random: real naming patterns, real token shapes, and the
 * lengths people actually produce (there's no length limit on any field in Keys).
 */
import { upgradeVault } from '@/core/migrate';
import type { Credential, CredentialVersion, VaultDoc } from '@/core/model';
import { TAG_ICON_GROUPS } from '@/features/tags/tag-icons';

/**
 * Fixtures are written in the format 1 shape (projects with hues, free-text labels) and go
 * through `upgradeVault`, so every fixture also exercises the migration.
 */
type LegacyVersion = Partial<Omit<CredentialVersion, 'tags'>> & {
  project?: string;
  labels?: string[];
};

/** A format 1 document: `upgradeVault` makes it a `VaultDoc`. */
function upgraded(doc: Omit<VaultDoc, 'tags'> & { projects: unknown[]; tags?: unknown }): VaultDoc {
  // The real vault's own tags would otherwise mix into the fixture.
  return upgradeVault({ ...doc, tags: [] });
}

const ALL_TAG_ICONS = TAG_ICON_GROUPS.flatMap((g) => g.icons.map((i) => i.id));

/** Gives worst-case tags every icon in turn, so the chooser's whole set shows up somewhere. */
function varyIcons(doc: VaultDoc): VaultDoc {
  return {
    ...doc,
    tags: doc.tags.map((t, i) => ({
      ...t,
      icon: ALL_TAG_ICONS[i % ALL_TAG_ICONS.length] ?? t.icon,
    })),
  };
}

export type FixtureMode = 'real' | 'worst' | 'empty' | 'one' | 'many';

export const FIXTURE_MODES: readonly { value: FixtureMode; label: string }[] = [
  { value: 'real', label: 'Demo data' },
  { value: 'worst', label: 'Worst case' },
  { value: 'empty', label: 'Empty' },
  { value: 'one', label: 'One' },
  { value: 'many', label: '1,500 rows' },
];

const DAY_MS = 24 * 60 * 60 * 1000;

function iso(daysFromNow: number): string {
  return new Date(Date.now() + daysFromNow * DAY_MS).toISOString();
}

let counter = 0;

/** A version with the boring fields filled in; `extra` overrides any of them. */
function version(extra: LegacyVersion, parents: string[] = []): CredentialVersion {
  counter += 1;
  return {
    versionId: `fx-v${counter}`,
    parents,
    createdAt: iso(-1),
    kind: 'token',
    name: 'Untitled',
    tags: [],
    notes: '',
    fields: {},
    files: {},
    env: {},
    ...extra,
  };
}

/** A credential with `count` linear versions, the last one being `latest`. */
function credential(id: string, latest: LegacyVersion, count = 1): Credential {
  const versions: CredentialVersion[] = [];
  let parent: string | undefined;
  for (let i = 0; i < count; i++) {
    const next = version({ ...latest, createdAt: iso(-(count - i)) }, parent ? [parent] : []);
    versions.push(next);
    parent = next.versionId;
  }
  return { id, versions };
}

const LONG_JWT =
  'eyJhbGciOiJSUzI1NiIsImtpZCI6Im5vcnRod2luZC1wcm9kLWV1LXdlc3QtMjAyNi0xMi0wNCIsInR5cCI6IkpXVCJ9.' +
  'eyJpc3MiOiJodHRwczovL2F1dGgubm9ydGh3aW5kLWluZHVzdHJpZXMtaG9sZGluZ3MuZXhhbXBsZS5jb20vIiwic3ViIjoic2VydmljZS1hY2NvdW50LXBheW1lbnRzLWdhdGV3YXktZXUtd2VzdC0xIiwiYXVkIjpbImh0dHBzOi8vYXBpLm5vcnRod2luZC1pbmR1c3RyaWVzLWhvbGRpbmdzLmV4YW1wbGUuY29tIl0sImV4cCI6MTc5ODc2MTYwMCwiaWF0IjoxNzY0ODA2NDAwLCJzY29wZSI6InBheW1lbnRzOnJlYWQgcGF5bWVudHM6d3JpdGUgcmVmdW5kczp3cml0ZSB3ZWJob29rczptYW5hZ2UifQ.' +
  'Qk9HVVNfU0lHTkFUVVJFX0ZPUl9VSV9URVNUSU5HX09OTFlfTk9UX0FfUkVBTF9LRVlfMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6';

const FAKE_PEM = [
  '-----BEGIN PRIVATE KEY-----',
  ...Array.from({ length: 26 }, (_, i) =>
    `MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC${String(i).padStart(2, '0')}FAKEFORUITESTS`.slice(
      0,
      64,
    ),
  ),
  '-----END PRIVATE KEY-----',
].join('\n');

const MANY_LABELS = [
  'payments',
  'pci',
  'eu-west-1',
  'needs-rotation-before-q3-security-audit-2027',
  'owner:aleksandra.wisniewska-kowalczyk',
  'oncall',
  'legacy',
  'terraform',
  'do-not-delete',
  'shared-with-contractors',
  'ci',
  'mobile',
  'ios',
  'android',
];

/** Every row of the worst-case list fails in a different way, as real data does. */
function worst(real: VaultDoc): VaultDoc {
  counter = 0;
  const projects = [
    {
      id: 'fx-p1',
      name: 'Northwind Industries Holdings customer portal (white-label)',
      hue: 30,
    },
    { id: 'fx-p2', name: 'Jo', hue: 200 },
    { id: 'fx-p3', name: 'Zahlungsabwicklungsinfrastrukturmigrationsprojekt', hue: 140 },
    { id: 'fx-p4', name: '🚀 Launch 2027', hue: 300 },
    { id: 'fx-p5', name: 'منصة الدفع', hue: 260 },
    ...Array.from({ length: 20 }, (_, i) => ({
      id: `fx-pp${i}`,
      name: `Client project ${i + 1}`,
      hue: (i * 37) % 360,
    })),
  ];
  const list: Credential[] = [
    credential(
      'fx-long-name',
      {
        name: 'Northwind Industries production payments gateway (EU-West, legacy v2 webhook signer)',
        kind: 'webhook-secret',
        provider: 'stripe',
        providerCredential: 'webhook-secret',
        environment: 'production',
        project: 'fx-p1',
        labels: MANY_LABELS,
        fields: { secret: 'whsec_9fQ2kXzB7nLw4RtY8vPmC1sD6hJ3gA5eU0oIqWxZ' },
        env: { secret: 'NORTHWIND_PAYMENTS_GATEWAY_EU_WEST_LEGACY_WEBHOOK_SIGNING_SECRET' },
        expiresAt: iso(-1200),
        expiresSource: 'manual',
        rotateEveryDays: 365,
        notes:
          'Rotated by Aleksandra Wiśniewska-Kowalczyk after the incident. Runbook: https://wiki.northwind-industries-holdings.example.com/engineering/payments/runbooks/webhook-signing-secret-rotation-procedure-v2-final\n\nDo NOT rotate during the EU payroll window (25th to 28th).',
        importedFrom:
          'northwind-payments-gateway-eu-west-1-production-legacy-v2-webhook-signer-2026-12-04.env',
      },
      240,
    ),
    credential('fx-unbreakable', {
      name: 'com.northwindindustries.mobile.android.release.upload-keystore.jks',
      kind: 'android.keystore',
      provider: 'google-cloud',
      environment: 'production',
      project: 'fx-p3',
      files: {
        'com.northwindindustries.mobile.android.release.upload-keystore-2026-12-04.jks': {
          id: 'fx-file-1',
          size: 48_234_112,
        },
        'AuthKey_ABCDEFGHIJ.p8': { id: 'fx-file-2', size: 257 },
      },
      fields: { store_password: 'correct-horse-battery-staple', alias: 'upload' },
      expiresAt: iso(0),
      expiresSource: 'certificate',
    }),
    credential('fx-jwt', {
      name: '🔑 Stripe 本番環境 シークレットキー',
      kind: 'token',
      provider: 'stripe',
      providerCredential: 'secret-key',
      environment: 'staging',
      project: 'fx-p4',
      fields: {
        value: LONG_JWT,
        login: 'bartholomew.fitzgerald@northwind-industries-holdings.example.com',
        host: 'https://api.eu-west-1.payments.northwind-industries-holdings.example.com/v2/',
      },
      expiresAt: iso(3),
      expiresSource: 'jwt',
    }),
    credential('fx-one-letter', { name: 'X', kind: 'note' }),
    credential('fx-arabic', {
      name: 'مفتاح واجهة برمجة التطبيقات للإنتاج',
      kind: 'database.url',
      environment: 'development',
      project: 'fx-p5',
      fields: {
        url: 'postgresql://payments_gateway_readwrite_eu_west_1:Zq8%21xK2%40vN7%23pL4%24@northwind-prod-payments-cluster.cluster-c9akciq32.eu-west-1.rds.amazonaws.example.com:5432/payments_production?sslmode=verify-full&application_name=gateway',
      },
    }),
    credential('fx-pem', {
      name: 'Ssh key for the build box',
      kind: 'ssh.key',
      labels: ['a'],
      fields: { private_key: FAKE_PEM },
      notes: 'x',
    }),
    credential('fx-login', {
      name: 'Admin console',
      kind: 'login',
      provider: 'github',
      environment: 'test',
      fields: {
        login:
          'aleksandra.wisniewska-kowalczyk+northwind-admin@northwind-industries-holdings.example.com',
        password: 'p',
        url: 'https://admin.northwind-industries-holdings.example.com/sso/saml2/idp/login?SAMLRequest=fZJNT8MwDIbvSPyHKvc2aYfQFG2TJiGkSXABxIGbm7prRfOBY2%2FAvydd',
        totp: 'JBSWY3DPEHPK3PXP',
      },
      rotateEveryDays: 1,
    }),
    credential('fx-custom', {
      name: 'Partner SFTP drop (Kühne + Nagel Logistik GmbH & Co. KG)',
      kind: 'custom:fx-kind',
      fields: {
        'Partner account number (assigned by onboarding team)': '4401-2208-9917-0043',
        'Very long field label that someone typed in a hurry while onboarding': 'yes',
      },
    }),
  ];
  // A conflict: two heads from the same parent.
  const base = version({ name: 'Edited on two laptops at once', kind: 'token' });
  const left = version(
    { name: 'Edited on two laptops at once', fields: { value: 'sk_live_left' }, createdAt: iso(0) },
    [base.versionId],
  );
  const right = version(
    {
      name: 'Edited on two laptops at once (the other one)',
      fields: { value: 'sk_live_right' },
      createdAt: iso(0),
    },
    [base.versionId],
  );
  list.push({ id: 'fx-conflict', versions: [base, left, right] });
  // Deleted items for the Recently deleted view.
  list.push(
    credential('fx-deleted', {
      name: 'Old Heroku API key from the 2019 migration that nobody remembers',
      deleted: true,
    }),
  );
  return varyIcons(
    upgraded({
      ...real,
      credentials: Object.fromEntries(list.map((c) => [c.id, c])),
      projects,
      customKinds: [
        {
          id: 'fx-kind',
          name: 'Partner SFTP drop with account number and onboarding checklist',
          fields: [
            {
              key: 'Partner account number (assigned by onboarding team)',
              label: 'Partner account number (assigned by onboarding team)',
              secret: false,
            },
            {
              key: 'Very long field label that someone typed in a hurry while onboarding',
              label: 'Very long field label that someone typed in a hurry while onboarding',
              secret: true,
            },
          ],
        },
      ],
      slots: [
        ...real.slots,
        {
          slotId: 'fx-slot-1',
          type: 'passkey',
          label: 'Aleksandra’s MacBook Pro (16-inch, 2026) in Chrome Canary',
          createdAt: iso(-400),
        },
        { slotId: 'fx-slot-2', type: 'passkey', label: 'J', createdAt: iso(-2) },
      ],
    }),
  );
}

function one(real: VaultDoc): VaultDoc {
  counter = 0;
  return upgraded({
    ...real,
    credentials: {
      'fx-only': credential('fx-only', {
        name: 'GitHub token',
        provider: 'github',
        project: 'fx-p1',
        environment: 'production',
        labels: ['ci'],
        fields: { value: 'ghp_FAKEFORUITESTS000000000000000000000' },
        expiresAt: iso(1),
        expiresSource: 'manual',
        rotateEveryDays: 1,
      }),
    },
    projects: [{ id: 'fx-p1', name: 'Splito', hue: 140 }],
  });
}

const KIND_CYCLE = ['token', 'login', 'access-key', 'tls.certificate', 'ssh.key', 'database.url'];
const ENV_CYCLE = ['production', 'staging', 'development', 'test', undefined] as const;
const MANY_COUNT = 1500;

function many(real: VaultDoc): VaultDoc {
  counter = 0;
  const projects = Array.from({ length: 40 }, (_, i) => ({
    id: `fx-m${i}`,
    name: `Service ${i + 1}`,
    hue: (i * 29) % 360,
  }));
  const credentials: Record<string, Credential> = {};
  for (let i = 0; i < MANY_COUNT; i++) {
    const id = `fx-many-${i}`;
    credentials[id] = credential(id, {
      name: `Credential ${String(i + 1).padStart(4, '0')} for service ${(i % 40) + 1}`,
      kind: KIND_CYCLE[i % KIND_CYCLE.length] ?? 'token',
      environment: ENV_CYCLE[i % ENV_CYCLE.length],
      project: `fx-m${i % 40}`,
      expiresAt: i % 6 === 0 ? iso((i % 90) - 30) : undefined,
      rotateEveryDays: i % 11 === 0 ? 1 : undefined,
      fields: { value: `value-${i}` },
    });
  }
  return upgraded({ ...real, credentials, projects });
}

const cache = new WeakMap<VaultDoc, Map<FixtureMode, VaultDoc>>();

/** The fixture for `mode`, built once per real vault so its identity is stable across renders. */
export function fixtureVault(real: VaultDoc, mode: FixtureMode): VaultDoc {
  if (mode === 'real') return real;
  let byMode = cache.get(real);
  if (!byMode) {
    byMode = new Map();
    cache.set(real, byMode);
  }
  let doc = byMode.get(mode);
  if (!doc) {
    doc =
      mode === 'worst'
        ? worst(real)
        : mode === 'one'
          ? one(real)
          : mode === 'many'
            ? many(real)
            : { ...real, credentials: {}, tags: [], customKinds: [] };
    byMode.set(mode, doc);
  }
  return doc;
}

const STORAGE_KEY = 'keys.dev.fixture';
const listeners = new Set<() => void>();

function isMode(value: unknown): value is FixtureMode {
  return FIXTURE_MODES.some((m) => m.value === value);
}

/** The chosen fixture, kept across reloads (dev only, so localStorage is fine for it). */
export function readFixtureMode(): FixtureMode {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return isMode(stored) ? stored : 'real';
  } catch {
    return 'real';
  }
}

export function setFixtureMode(mode: FixtureMode) {
  try {
    if (mode === 'real') localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // Storage refused: the choice still applies until reload.
  }
  current = mode;
  listeners.forEach((listener) => listener());
}

let current: FixtureMode | undefined;

export function subscribeFixtureMode(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getFixtureMode(): FixtureMode {
  return (current ??= readFixtureMode());
}
