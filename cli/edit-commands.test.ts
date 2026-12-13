import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { makeCertificate, privateKeyPem } from '@/core/expiry/test-fixtures';
import { firstVersion } from '@/core/import/plan';
import { currentVersion } from '@/core/merge';
import type { CredentialVersion, VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
import { recognizeFilesReport } from '@/core/recognize';

import { EXIT } from './errors';
import { main } from './main';
import { URL_BASE, world } from './test/harness';

/** `keys new`, `attach`, `detach`, `file-rename`, `expiry`, `unset`, `notes`, `environment`, `delete`, `restore`. */

const TOKEN = 'client-id.access\nclient-secret-value\n';
const STRIPE = 'sk_test_51NcCLIexample000000000000';
const SA_JSON = JSON.stringify({
  type: 'service_account',
  project_id: 'splito-expense-app',
  private_key_id: 'ebdac7a39bda0000',
  private_key: '-----BEGIN PRIVATE KEY-----\\nMIIfake\\n-----END PRIVATE KEY-----\\n',
  client_email: 'splito-play-reader@splito-expense-app.iam.gserviceaccount.com',
  client_id: '1234567890',
});
const DAY_MS = 86_400_000;

type World = Awaited<ReturnType<typeof world>>;
let current: World | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

/** A web vault with a Stripe token tagged Splito, and the CLI logged in. */
async function loggedIn(): Promise<World> {
  const w = await world({});
  current = w;
  const { recoveryKey } = await w.web.setup('MacBook');
  await w.web.save((draft: VaultDoc) => {
    const tagId = newId();
    draft.tags.push({ id: tagId, name: 'Splito', icon: 'folder', colour: 'lime' });
    const id = newId();
    draft.credentials[id] = {
      id,
      versions: [
        {
          versionId: newId(),
          parents: [],
          createdAt: new Date().toISOString(),
          kind: 'token',
          name: 'Stripe',
          tags: [tagId],
          notes: '',
          fields: { value: STRIPE },
          files: {},
          env: {},
        },
      ],
    };
  });
  w.pipe(TOKEN);
  w.answer(recoveryKey);
  expect(await main(['login', '--url', URL_BASE, '--label', 'CLI on test'], w.ctx)).toBe(EXIT.ok);
  return w;
}

async function run(w: World, ...argv: string[]) {
  w.output.out = '';
  w.output.err = '';
  const code = await main(argv, w.ctx);
  return { code, out: w.output.out, err: w.output.err };
}

/** The web's view of the live credential called `name`, after a refresh. */
async function web(w: World, name: string) {
  await w.web.refresh();
  const vault = w.web.getSnapshot().vault;
  const found = Object.values(vault?.credentials ?? {}).find(
    (c) => currentVersion(c).name === name,
  );
  const version = found && currentVersion(found);
  return { vault, credential: found, version, versions: found?.versions.length ?? 0 };
}

/** Writes `content` into the temp home and returns its path. */
async function local(w: World, name: string, content: string | Uint8Array): Promise<string> {
  const path = join(w.paths.home, name);
  await writeFile(path, content);
  return path;
}

/** A version's content without ids and times, to compare what two sides saved. */
function shape(v: CredentialVersion | undefined) {
  if (!v) return undefined;
  const { versionId: _id, parents: _p, createdAt: _c, files, ...rest } = v;
  return {
    ...rest,
    files: Object.fromEntries(Object.entries(files).map(([n, f]) => [n, { size: f.size }])),
  };
}

describe('keys new', () => {
  it('--from saves what the web import saves, and the file decrypts byte for byte', async () => {
    const w = await loggedIn();
    const path = await local(w, 'splito-expense-app-ebdac7a39bda.json', SA_JSON);
    const name = 'Play read-only service account (splito-play-reader)';
    const out = await run(
      w,
      'new',
      name,
      '--kind',
      'Google service account',
      '--from',
      path,
      '--tag',
      'Splito',
    );
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(out.err).toContain('Filled Project, Client email, Key ID.');
    expect(out.err).toContain('Attached splito-expense-app-ebdac7a39bda.json.');
    expect(out.out + out.err).not.toContain('MIIfake');

    const { version, vault } = await web(w, name);
    const bytes = new TextEncoder().encode(SA_JSON);
    const report = await recognizeFilesReport([
      { name: 'splito-expense-app-ebdac7a39bda.json', bytes },
    ]);
    const candidate = { ...report.candidates[0]!, name };
    const tag = vault?.tags.find((t) => t.name === 'Splito')?.id ?? '';
    const imported = firstVersion(
      candidate,
      { 'splito-expense-app-ebdac7a39bda.json': { id: 'x', size: bytes.length } },
      [tag],
    );
    expect(shape(version)).toEqual(
      shape({ ...imported, versionId: '', parents: [], createdAt: '' }),
    );
    expect(version?.fields).toEqual({
      project_id: 'splito-expense-app',
      client_email: 'splito-play-reader@splito-expense-app.iam.gserviceaccount.com',
      private_key_id: 'ebdac7a39bda0000',
    });
    const fileId = version?.files['splito-expense-app-ebdac7a39bda.json']?.id ?? '';
    expect(new TextDecoder().decode(await w.web.readFile(fileId))).toBe(SA_JSON);

    const verify = await run(
      w,
      'verify',
      name,
      '--file',
      'splito-expense-app-ebdac7a39bda.json',
      path,
    );
    expect(verify.out).toBe('MATCH\n');
    // The same name again is refused, and nothing new is stored.
    const files = [...w.store.keys()].filter((k) => k.startsWith('files/')).length;
    const again = await run(w, 'new', name, '--kind', 'gcp.service-account', '--from', path);
    expect(again.code).toBe(EXIT.usage);
    expect([...w.store.keys()].filter((k) => k.startsWith('files/')).length).toBe(files);
  });

  it('refuses a file of another kind, and takes a secret only from stdin', async () => {
    const w = await loggedIn();
    const path = await local(w, 'sa.json', SA_JSON);
    const wrong = await run(w, 'new', 'X', '--kind', 'token', '--from', path);
    expect(wrong.code).toBe(EXIT.usage);
    expect(wrong.err).toContain('Use --kind gcp.service-account');
    expect((await run(w, 'new', 'Y', '--kind', 'token')).err).toContain('Pipe the');
    w.pipe('ghp_secretvalue\n');
    const made = await run(w, 'new', 'GitHub', '--kind', 'token', '--env', 'production');
    expect(made.code, made.err).toBe(EXIT.ok);
    const { version } = await web(w, 'GitHub');
    expect(version).toMatchObject({
      fields: { value: 'ghp_secretvalue' },
      environment: 'production',
    });
    expect((await run(w, 'new', 'Z', '--kind', 'nope')).code).toBe(EXIT.usage);
  });

  it('takes a license key from stdin, and moves a token into one', async () => {
    const w = await loggedIn();
    w.pipe('AAAA-BBBB\n');
    const made = await run(w, 'new', 'Editor', '--kind', 'license key');
    expect(made.code, made.err).toBe(EXIT.ok);
    expect((await web(w, 'Editor')).version).toMatchObject({
      kind: 'license-key',
      fields: { license_key: 'AAAA-BBBB' },
    });
    w.pipe('CCCC-DDDD\n');
    await run(w, 'new', 'Old', '--kind', 'token');
    const moved = await run(w, 'kind', 'Old', 'license-key');
    expect(moved.code, moved.err).toBe(EXIT.ok);
    expect((await web(w, 'Old')).version?.fields).toEqual({ license_key: 'CCCC-DDDD' });
  });

  it('a certificate gets its domains and expiry read, as Import does', async () => {
    const w = await loggedIn();
    const soon = new Date(Date.now() + 30 * DAY_MS);
    const cert = await makeCertificate('example.com', soon);
    const path = await local(w, 'site.pem', cert.pem);
    const out = await run(w, 'new', 'Site', '--kind', 'tls.certificate', '--from', path);
    expect(out.code, out.err).toBe(EXIT.ok);
    const { version } = await web(w, 'Site');
    expect(version).toMatchObject({
      fields: { domains: 'example.com' },
      expiresSource: 'certificate',
    });
    expect(version?.expiresAt?.slice(0, 10)).toBe(soon.toISOString().slice(0, 10));
  });

  it('an Apple .p8 takes --apple-purpose, and its Key ID comes from an AuthKey_ name', async () => {
    const w = await loggedIn();
    const p8 = await makeCertificate('apple', new Date(Date.now() + 30 * DAY_MS));
    const pem = await privateKeyPem(p8.keys);
    const path = await local(w, 'AuthKey_ABCDE12345.p8', pem);

    const asks = await run(w, 'new', 'ASC', '--kind', 'apple.p8', '--from', path);
    expect(asks.code).toBe(EXIT.usage);
    expect(asks.err).toContain('--apple-purpose app-store-connect');
    const bad = await run(
      w,
      'new',
      'ASC',
      '--kind',
      'apple.p8',
      '--from',
      path,
      '--apple-purpose',
      'x',
    );
    expect(bad.code).toBe(EXIT.usage);
    expect(
      (await run(w, 'new', 'ASC', '--kind', 'apple.p8', '--apple-purpose', 'push-notifications'))
        .code,
    ).toBe(EXIT.usage);

    const made = await run(
      w,
      'new',
      'ASC',
      '--kind',
      'apple.p8',
      '--from',
      path,
      '--apple-purpose',
      'app-store-connect',
    );
    expect(made.code, made.err).toBe(EXIT.ok);
    expect(made.err).toContain('Key ID');
    expect(made.out + made.err).not.toContain('PRIVATE KEY');
    const { version } = await web(w, 'ASC');
    expect(version).toMatchObject({
      kind: 'apple.p8',
      name: 'ASC',
      fields: { key_id: 'ABCDE12345', purpose: 'app-store-connect' },
    });
    expect(Object.keys(version?.files ?? {})).toEqual(['AuthKey_ABCDE12345.p8']);
  });
});

describe('files', () => {
  it('attaches, replaces with the expiry read again, renames and removes', async () => {
    const w = await loggedIn();
    const first = await makeCertificate('example.com', new Date(Date.now() + 30 * DAY_MS));
    await run(
      w,
      'new',
      'Site',
      '--kind',
      'tls.certificate',
      '--from',
      await local(w, 'site.pem', first.pem),
    );

    const later = new Date(Date.now() + 300 * DAY_MS);
    const second = await makeCertificate('example.com', later);
    const newer = await local(w, 'newer.pem', second.pem);
    const replaced = await run(w, 'attach', 'Site', newer, '--as', 'site.pem');
    expect(replaced.code, replaced.err).toBe(EXIT.ok);
    expect(replaced.err).toContain('Replaced site.pem on Site.');
    expect(replaced.err).toContain(`Expiry read again: ${later.toISOString().slice(0, 10)}.`);
    let state = await web(w, 'Site');
    expect(Object.keys(state.version?.files ?? {})).toEqual(['site.pem']);
    expect(
      new TextDecoder().decode(await w.web.readFile(state.version?.files['site.pem']?.id ?? '')),
    ).toBe(second.pem);
    // The same bytes again change nothing.
    const versions = state.versions;
    expect((await run(w, 'attach', 'Site', newer, '--as', 'site.pem')).err).toContain(
      'already has',
    );
    expect((await web(w, 'Site')).versions).toBe(versions);

    const binary = new Uint8Array([0, 1, 2, 255, 254]);
    expect((await run(w, 'attach', 'Site', await local(w, 'chain.der', binary))).code).toBe(
      EXIT.ok,
    );
    state = await web(w, 'Site');
    expect(await w.web.readFile(state.version?.files['chain.der']?.id ?? '')).toEqual(binary);

    expect((await run(w, 'env-name', 'Site', '--file', 'chain.der', 'CHAIN')).code).toBe(EXIT.ok);
    expect((await run(w, 'file-rename', 'Site', 'chain.der', 'a/b')).err).toContain('slashes');
    expect((await run(w, 'file-rename', 'Site', 'chain.der', 'SITE.pem')).err).toContain(
      'Another file has this name.',
    );
    expect((await run(w, 'file-rename', 'Site', 'chain.der', ' ')).code).toBe(EXIT.usage);
    const renamed = await run(w, 'file-rename', 'Site', 'chain.der', 'chain.crt');
    expect(renamed.code, renamed.err).toBe(EXIT.ok);
    state = await web(w, 'Site');
    expect(Object.keys(state.version?.files ?? {})).toEqual(['site.pem', 'chain.crt']);
    expect(state.version?.env).toEqual({ '@file:chain.crt': 'CHAIN' });
    const count = state.versions;
    expect((await run(w, 'file-rename', 'Site', 'chain.crt', 'chain.crt')).code).toBe(EXIT.ok);
    expect((await web(w, 'Site')).versions).toBe(count);

    expect((await run(w, 'detach', 'Site', 'chain.crt')).err).toContain('Removed chain.crt');
    state = await web(w, 'Site');
    expect(Object.keys(state.version?.files ?? {})).toEqual(['site.pem']);
    expect(state.version?.env).toEqual({});
    expect((await run(w, 'detach', 'Site', 'nope')).code).toBe(EXIT.notFound);
  });

  it('attaching an AuthKey_<id>.p8 fills an Apple key’s empty Key ID, as the editor does', async () => {
    const w = await loggedIn();
    const p8 = await makeCertificate('apple', new Date(Date.now() + 30 * DAY_MS));
    const pem = await privateKeyPem(p8.keys);
    const plain = await local(w, 'key.p8', pem);
    const made = await run(
      w,
      'new',
      'Push key',
      '--kind',
      'apple.p8',
      '--from',
      plain,
      '--apple-purpose',
      'push-notifications',
    );
    expect(made.code, made.err).toBe(EXIT.ok);
    expect((await web(w, 'Push key')).version?.fields.key_id).toBeUndefined();

    const named = await local(w, 'AuthKey_ZYXWV98765.p8', pem);
    const attached = await run(w, 'attach', 'Push key', named);
    expect(attached.code, attached.err).toBe(EXIT.ok);
    expect(attached.err).toContain('Key ID ZYXWV98765, from the file name.');
    expect((await web(w, 'Push key')).version?.fields.key_id).toBe('ZYXWV98765');

    // A Key ID already set is kept.
    const other = await local(w, 'AuthKey_AAAAA11111.p8', pem);
    expect((await run(w, 'attach', 'Push key', other)).err).not.toContain('Key ID');
    expect((await web(w, 'Push key')).version?.fields.key_id).toBe('ZYXWV98765');
  });

  it('refuses a kind without files, a missing path, and removing the only secret', async () => {
    const w = await loggedIn();
    const path = await local(w, 'x.txt', 'hello');
    expect((await run(w, 'attach', 'Stripe', path)).err).toContain('doesn’t keep files');
    expect((await run(w, 'attach', 'Stripe', join(w.paths.home, 'missing'))).code).toBe(
      EXIT.notFound,
    );
    const cert = await makeCertificate('a.com', new Date(Date.now() + DAY_MS * 10));
    await run(
      w,
      'new',
      'A',
      '--kind',
      'tls.certificate',
      '--from',
      await local(w, 'a.pem', cert.pem),
    );
    // The certificate's expiry is read from it, so removing it can't read a date.
    expect((await run(w, 'detach', 'A', 'a.pem')).code).toBe(EXIT.usage);
    expect(Object.keys((await web(w, 'A')).version?.files ?? {})).toEqual(['a.pem']);
  });
});

describe('expiry, fields, notes, environment', () => {
  it('sets, clears and reads the expiry, saving nothing for a no-op', async () => {
    const w = await loggedIn();
    expect((await run(w, 'expiry', 'Stripe', '2027-11-18')).err).toContain(
      'Stripe expires 2027-11-18.',
    );
    let state = await web(w, 'Stripe');
    expect(state.version).toMatchObject({
      expiresAt: '2027-11-18T00:00:00.000Z',
      expiresSource: 'manual',
    });
    const versions = state.versions;
    expect((await run(w, 'expiry', 'Stripe', '2027-11-18')).err).toContain('already');
    expect((await web(w, 'Stripe')).versions).toBe(versions);
    expect((await run(w, 'expiry', 'Stripe', '2027-02-30')).code).toBe(EXIT.usage);
    expect((await run(w, 'expiry', 'Stripe', 'soon')).code).toBe(EXIT.usage);
    expect((await run(w, 'expiry', 'Stripe', '--clear', '--read')).code).toBe(EXIT.usage);
    expect((await run(w, 'expiry', 'Stripe', '--clear')).err).toContain('Cleared');
    state = await web(w, 'Stripe');
    expect(state.version?.expiresAt).toBeUndefined();
    expect(state.version?.expiresSource).toBeUndefined();
    // A token that isn't a JWT has no date to read.
    expect((await run(w, 'expiry', 'Stripe', '--read')).code).toBe(EXIT.usage);

    const cert = await makeCertificate('b.com', new Date('2028-01-02T00:00:00Z'));
    await run(
      w,
      'new',
      'B',
      '--kind',
      'tls.certificate',
      '--from',
      await local(w, 'b.pem', cert.pem),
    );
    await run(w, 'expiry', 'B', '2030-01-01');
    const read = await run(w, 'expiry', 'B', '--read');
    expect(read.err).toContain('B expires 2028-01-02 (read from the credential).');
    expect((await web(w, 'B')).version?.expiresSource).toBe('certificate');
  });

  it('unsets a field, but never the only secret', async () => {
    const w = await loggedIn();
    w.pipe('user');
    await run(w, 'set', 'Mail', 'username', '--kind', 'password');
    w.pipe('hunter2');
    await run(w, 'set', 'Mail', 'password');
    expect((await run(w, 'unset', 'Mail', 'password')).code).toBe(EXIT.usage);
    expect((await run(w, 'unset', 'Mail', 'Username')).err).toContain('Cleared Mail’s Username.');
    expect((await web(w, 'Mail')).version?.fields).toEqual({ password: 'hunter2' });
    expect((await run(w, 'unset', 'Mail', 'username')).err).toContain('already empty');
    expect((await run(w, 'unset', 'Mail', 'nope')).code).toBe(EXIT.notFound);
  });

  it('notes come from stdin, read back only as a secret in agent mode', async () => {
    const w = await loggedIn();
    w.pipe('rotate with the dashboard\nsecond line\n');
    expect((await run(w, 'notes', 'Stripe')).err).toContain('Saved Stripe’s notes.');
    expect((await web(w, 'Stripe')).version?.notes).toBe('rotate with the dashboard\nsecond line');
    expect((await run(w, 'get', 'Stripe', '--notes')).out).toBe(
      'rotate with the dashboard\nsecond line\n',
    );
    expect((await run(w, 'notes', 'Stripe', 'typed notes')).code).toBe(EXIT.usage);

    w.ctx.agentMode = true;
    const refused = await run(w, 'get', 'Stripe', '--notes');
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.out + refused.err).not.toContain('rotate');
    expect((await run(w, 'get', 'Stripe', '--notes', '--copy')).code).toBe(EXIT.ok);
    expect(w.clipboard.text).toBe('rotate with the dashboard\nsecond line');
    expect((await run(w, 'get', 'Stripe', '--notes', '--sha256')).out).toMatch(/^[0-9a-f]{64}\n$/);
    w.ctx.agentMode = false;

    expect((await run(w, 'notes', 'Stripe', '--clear')).err).toContain('Removed');
    expect((await web(w, 'Stripe')).version?.notes).toBe('');
    expect((await run(w, 'get', 'Stripe', '--notes')).code).toBe(EXIT.notFound);
  });

  it('sets and clears the environment', async () => {
    const w = await loggedIn();
    expect((await run(w, 'environment', 'Stripe', 'staging')).err).toContain('staging');
    expect((await web(w, 'Stripe')).version?.environment).toBe('staging');
    expect((await run(w, 'environment', 'Stripe', 'moon')).code).toBe(EXIT.usage);
    expect((await run(w, 'environment', 'Stripe', '--clear')).code).toBe(EXIT.ok);
    expect((await web(w, 'Stripe')).version?.environment).toBeUndefined();
    expect((await run(w, 'environment', 'Stripe', '--clear')).err).toContain('has no environment');
  });
});

describe('delete and restore', () => {
  it('asks in a terminal, needs --yes otherwise, and restores by name or id', async () => {
    const w = await loggedIn();
    expect((await run(w, 'delete', 'Stripe')).code).toBe(EXIT.usage);
    w.interactiveTerminal(true);
    w.answer('n');
    expect((await run(w, 'delete', 'Stripe')).code).toBe(EXIT.locked);
    expect((await web(w, 'Stripe')).version?.deleted).toBeFalsy();
    w.answer('yes');
    expect((await run(w, 'delete', 'Stripe')).err).toContain('Recently deleted');
    w.interactiveTerminal(false);
    const { version, credential } = await web(w, 'Stripe');
    expect(version?.deleted).toBe(true);
    expect((await run(w, 'show', 'Stripe')).code).toBe(EXIT.notFound);

    expect((await run(w, 'restore', 'stripe')).err).toContain('Restored Stripe.');
    expect((await web(w, 'Stripe')).version?.deleted).toBe(false);
    expect((await run(w, 'restore', 'Stripe')).err).toContain('isn’t deleted');

    w.ctx.agentMode = true;
    expect((await run(w, 'delete', 'Stripe')).code).toBe(EXIT.usage);
    expect((await run(w, 'delete', 'Stripe', '--yes')).code).toBe(EXIT.ok);
    expect((await run(w, 'restore', '--id', credential?.id ?? '')).code).toBe(EXIT.ok);
    expect((await web(w, 'Stripe')).version?.deleted).toBe(false);
    expect((await run(w, 'restore', 'Nothing')).code).toBe(EXIT.notFound);
  });
});
