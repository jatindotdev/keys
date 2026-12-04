import { describe, expect, it } from 'vitest';

import {
  ENV_OFF,
  envNames,
  envPlan,
  exportDotenv,
  exportDotenvFor,
  parseDotenv,
  quoteDotenvValue,
  toDotenv,
  upperSnake,
} from './env';
import { emptyVault, type CredentialVersion, type CustomKind } from './model';

function version(
  partial: Partial<CredentialVersion> & Pick<CredentialVersion, 'kind' | 'name'>,
): CredentialVersion {
  return {
    versionId: 'v',
    parents: [],
    createdAt: '2026-12-04T00:00:00Z',
    tags: [],
    notes: '',
    fields: {},
    files: {},
    env: {},
    ...partial,
  };
}

const file = { id: 'f', size: 1 };

describe('envNames', () => {
  it('uses the provider credential name for the main secret', () => {
    const v = version({
      kind: 'token',
      name: 'Stripe live',
      provider: 'stripe',
      providerCredential: 'secret-key',
      fields: { value: 'x', login: 'me' },
    });
    expect(envNames(v)).toEqual([{ field: 'value', name: 'STRIPE_SECRET_KEY' }]);
  });

  it('lets the credential name a field, and falls back to the name in upper snake case', () => {
    expect(
      envNames(version({ kind: 'token', name: 'My 2nd key!', fields: { value: 'x' } })),
    ).toEqual([{ field: 'value', name: 'MY_2ND_KEY' }]);
    const own = version({
      kind: 'token',
      name: 'k',
      provider: 'stripe',
      providerCredential: 'secret-key',
      fields: { value: 'x' },
      env: { value: 'STRIPE_LIVE' },
    });
    expect(envNames(own)).toEqual([{ field: 'value', name: 'STRIPE_LIVE' }]);
  });

  it("suffixes a fallback name with the field when the secret isn't a token value", () => {
    const login = version({
      kind: 'login',
      name: 'GitHub',
      fields: { login: 'me', password: 'x' },
    });
    expect(envNames(login).find((n) => n.field === 'password')?.name).toBe('GITHUB_PASSWORD');
    const named = version({ kind: 'login', name: 'Admin password', fields: { password: 'x' } });
    expect(envNames(named).find((n) => n.field === 'password')?.name).toBe('ADMIN_PASSWORD');
  });

  it('gives shape defaults, skipping empty fields, and keeps AWS names on access keys', () => {
    const v = version({
      kind: 'access-key',
      name: 'R2',
      provider: 'aws',
      providerCredential: 'access-key',
      fields: { access_key_id: 'a', secret_access_key: 'b' },
    });
    expect(envNames(v)).toEqual([
      { field: 'secret_access_key', name: 'AWS_SECRET_ACCESS_KEY' },
      { field: 'access_key_id', name: 'AWS_ACCESS_KEY_ID' },
    ]);
  });

  it('names the one file of file-only kinds', () => {
    const v = version({ kind: 'kubeconfig', name: 'Prod cluster', files: { config: file } });
    expect(envNames(v)).toEqual([{ field: '@file:config', name: 'KUBECONFIG' }]);
    expect(envNames(version({ kind: 'kubeconfig', name: 'Empty' }))).toEqual([]);
  });

  it('exports a bundle as its own keys and warns on bad names', () => {
    const plan = envPlan(
      version({ kind: 'env.bundle', name: '.env', fields: { API_URL: 'u', 'bad-name': 'x' } }),
    );
    expect(plan.names).toEqual([{ field: 'API_URL', name: 'API_URL' }]);
    expect(plan.warnings).toEqual([
      '.env: bad-name isn’t a valid environment variable name, so it was skipped.',
    ]);
  });

  it('only uses explicit names on kinds without env, and custom kind names', () => {
    expect(envNames(version({ kind: 'note', name: 'n', fields: { text: 't' } }))).toEqual([]);
    expect(
      envNames(version({ kind: 'note', name: 'n', fields: { text: 't' }, env: { text: 'NOTE' } })),
    ).toEqual([{ field: 'text', name: 'NOTE' }]);
    const mux = {
      id: 'm',
      name: 'Mux',
      fields: [{ key: 'token_secret', label: 'Secret', secret: true }],
      env: { token_secret: 'MUX_TOKEN_SECRET' },
    } as CustomKind;
    expect(
      envNames(version({ kind: 'custom:m', name: 'Mux', fields: { token_secret: 's' } }), [mux]),
    ).toEqual([{ field: 'token_secret', name: 'MUX_TOKEN_SECRET' }]);
  });

  it('warns about a name used twice and a field the kind lacks', () => {
    const plan = envPlan(
      version({
        kind: 'smtp',
        name: 'Mail',
        fields: { host: 'h', login: 'l', password: 'p' },
        env: { login: 'SMTP_HOST', nope: 'X' },
      }),
    );
    expect(plan.warnings).toContain(
      'Mail: nope isn’t a field of its kind, so its env name was skipped.',
    );
    expect(plan.warnings.some((w) => w.includes('both set SMTP_HOST'))).toBe(true);
  });

  it('never exports a field or file whose own entry is off, even by default, and warns nothing', () => {
    const oauth = version({
      kind: 'oauth-client',
      name: 'Google sign in',
      fields: { client_id: 'id', client_secret: 's' },
      env: { client_secret: ENV_OFF, client_id: 'GOOGLE_CLIENT_ID' },
    });
    expect(envPlan(oauth)).toEqual({
      names: [{ field: 'client_id', name: 'GOOGLE_CLIENT_ID' }],
      warnings: [],
    });
    const aws = version({
      kind: 'access-key',
      name: 'R2',
      fields: { access_key_id: 'a', secret_access_key: 's', region: 'auto' },
      env: { region: ENV_OFF },
    });
    expect(envNames(aws).map((n) => n.name)).toEqual([
      'AWS_SECRET_ACCESS_KEY',
      'AWS_ACCESS_KEY_ID',
    ]);
    const k = version({
      kind: 'kubeconfig',
      name: 'Cluster',
      files: { config: file },
      env: { '@file:config': ENV_OFF },
    });
    expect(envPlan(k)).toEqual({ names: [], warnings: [] });
  });

  it('upper-snakes names', () => {
    expect(upperSnake('Stripe live')).toBe('STRIPE_LIVE');
    expect(upperSnake('9 lives')).toBe('_9_LIVES');
    expect(upperSnake('!!!')).toBeUndefined();
  });
});

describe('parseDotenv', () => {
  it('reads quotes, export, comments and multiline values', () => {
    const text = [
      '# comment',
      'export A=1',
      'B = two words # trailing',
      "C='single # kept $HOME'",
      'D="line\\nbreak \\"q\\" \\$x"',
      'E="multi',
      'line"',
      'F=`tick`',
      'not a pair',
      'G=',
      'A=override',
      'H=has#hash',
    ].join('\r\n');
    expect(parseDotenv(text)).toEqual([
      { key: 'B', value: 'two words' },
      { key: 'C', value: 'single # kept $HOME' },
      { key: 'D', value: 'line\nbreak "q" $x' },
      { key: 'E', value: 'multi\nline' },
      { key: 'F', value: 'tick' },
      { key: 'G', value: '' },
      { key: 'A', value: 'override' },
      { key: 'H', value: 'has#hash' },
    ]);
  });

  it('reads an unclosed quote as a bare value', () => {
    expect(parseDotenv('A="open\nB=2')).toEqual([
      { key: 'A', value: '"open' },
      { key: 'B', value: '2' },
    ]);
  });
});

describe('toDotenv', () => {
  it('quotes only when needed and round-trips', () => {
    expect(quoteDotenvValue('sk_live_abc')).toBe('sk_live_abc');
    expect(quoteDotenvValue('a b')).toBe("'a b'");
    expect(quoteDotenvValue("it's")).toBe('"it\'s"');
    const entries = [
      { key: 'PLAIN', value: 'postgres://u:p@h:5432/db' },
      { key: 'SPACE', value: 'two words # not a comment' },
      { key: 'PEM', value: '-----BEGIN KEY-----\nabc\n-----END KEY-----' },
      { key: 'TRICKY', value: `it's "quoted" $HOME \\ tab\there` },
      { key: 'EMPTY', value: '' },
    ];
    expect(parseDotenv(toDotenv(entries))).toEqual(entries);
  });
});

describe('exportDotenv', () => {
  it('exports names, keeps the first of a clash and leaves files out', () => {
    const a = version({ kind: 'database.url', name: 'Main db', fields: { url: 'postgres://a' } });
    const b = version({ kind: 'database.url', name: 'Other db', fields: { url: 'postgres://b' } });
    const k = version({ kind: 'kubeconfig', name: 'Cluster', files: { config: file } });
    const gone = version({ kind: 'token', name: 'Gone', fields: { value: 'x' }, deleted: true });
    const out = exportDotenv([a, b, k, gone]);
    expect(out.text).toBe('DATABASE_URL=postgres://a\n');
    expect(out.warnings).toEqual([
      'Main db and Other db both set DATABASE_URL. Kept Main db.',
      'Cluster: KUBECONFIG points at a file, so it isn’t in the .env export.',
    ]);
  });

  it('leaves out a field whose export is off', () => {
    const v = version({
      kind: 'oauth-client',
      name: 'App',
      fields: { client_id: 'id', client_secret: 's' },
      env: { client_id: 'APP_CLIENT_ID', client_secret: ENV_OFF },
    });
    expect(exportDotenv([v])).toEqual({
      text: 'APP_CLIENT_ID=id\n',
      entries: [{ key: 'APP_CLIENT_ID', value: 'id' }],
      warnings: [],
    });
  });
});

describe('exportDotenvFor', () => {
  it('exports the live credentials carrying every tag, in one environment', () => {
    const vault = emptyVault();
    const put = (
      id: string,
      v: Partial<CredentialVersion> & Pick<CredentialVersion, 'kind' | 'name'>,
    ) => {
      vault.credentials[id] = { id, versions: [version({ ...v, versionId: id })] };
    };
    put('a', {
      kind: 'database.url',
      name: 'B db',
      fields: { url: 'b' },
      tags: ['app'],
      environment: 'production',
    });
    put('b', {
      kind: 'database.url',
      name: 'A db',
      fields: { url: 'a' },
      tags: ['app', 'x'],
      environment: 'production',
    });
    put('c', {
      kind: 'smtp',
      name: 'Mail',
      fields: { host: 'h', password: 'p' },
      tags: ['app'],
      environment: 'staging',
    });
    put('d', {
      kind: 'smtp',
      name: 'Other',
      fields: { host: 'o' },
      tags: ['other'],
      environment: 'production',
    });
    put('e', {
      kind: 'database.url',
      name: 'Gone',
      fields: { url: 'g' },
      tags: ['app'],
      deleted: true,
    });
    const prod = exportDotenvFor(vault, { tags: ['app'], environment: 'production' });
    expect(prod.count).toBe(2);
    expect(prod.text).toBe('DATABASE_URL=a\n');
    expect(prod.warnings).toEqual(['A db and B db both set DATABASE_URL. Kept A db.']);
    expect(exportDotenvFor(vault, { tags: ['app'], environment: 'staging' }).text).toBe(
      'SMTP_PASSWORD=p\nSMTP_HOST=h\n',
    );
    expect(exportDotenvFor(vault, { tags: ['app', 'x'] }).count).toBe(1);
    expect(exportDotenvFor(vault, { tags: ['app'] }).count).toBe(3);
  });
});
