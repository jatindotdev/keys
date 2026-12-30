import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { currentVersion } from '@/core/merge';
import type { VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
import { LastPasskeyError } from '@/vault/session';
import { isCliSlotFile } from '@/vault/slots';

import { RECOVERY_KEY, slotKey, WAITING_RECOVERY_PREFIX } from '../shared/objects';
import { type AppVersion, FORMAT_BEFORE_VERSION_ENDPOINT, VAULT_FORMAT } from '../shared/version';
import { SLOT_CHECK_MS, SLOT_RETRY_MS } from './agent';
import { APP_TOO_OLD } from './app-version';
import { requireConfig } from './config';
import { EXIT } from './errors';
import { main, usageCommands } from './main';
import { type TestClock, TEST_BUILD, URL_BASE, world } from './test/harness';

const TOKEN = 'client-id.access\nclient-secret-value\n';
const STRIPE = 'sk_test_51NcCLIexample000000000000';
/** The URL `keys login` used when it had a default, kept in setups made back then. */
const OLD_DEFAULT_URL = 'https://keys.jatinkumar.dev';

type World = Awaited<ReturnType<typeof world>>;
let current: World | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

/** A web device makes the vault with a passkey and two credentials, then the CLI logs in. */
async function loggedIn(
  idleMs?: number,
  clock: TestClock = {},
  tickMs?: number,
): Promise<World & { recoveryKey: string }> {
  const w = await world({ idleMs, tickMs });
  Object.assign(w.clock, clock);
  current = w;
  const { recoveryKey } = await w.web.setup('MacBook');
  await w.web.save((draft: VaultDoc) => {
    const tagId = newId();
    draft.tags.push({ id: tagId, name: 'Splito', icon: 'folder', colour: 'lime' });
    const make = (
      name: string,
      kind: string,
      fields: Record<string, string>,
      environment?: 'production',
    ) => {
      const id = newId();
      draft.credentials[id] = {
        id,
        versions: [
          {
            versionId: newId(),
            parents: [],
            createdAt: new Date().toISOString(),
            kind,
            name,
            tags: [tagId],
            ...(environment ? { environment } : {}),
            notes: '',
            fields,
            files: {},
            env: {},
          },
        ],
      };
    };
    make('Stripe', 'token', { value: STRIPE }, 'production');
    make('Database', 'database.url', { url: 'postgres://u:p@db/x' });
  });
  w.pipe(TOKEN);
  w.answer(recoveryKey);
  const code = await main(['login', '--url', URL_BASE, '--label', 'CLI on test'], w.ctx);
  expect(code, w.output.err).toBe(EXIT.ok);
  return { ...w, recoveryKey };
}

async function run(w: World, ...argv: string[]) {
  w.output.out = '';
  w.output.err = '';
  const code = await main(argv, w.ctx);
  return { code, out: w.output.out, err: w.output.err };
}

/** Every file under `dir`: its mode, size, change time and content hash. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const info = await stat(path);
    const hash = entry.isFile()
      ? createHash('sha256')
          .update(await readFile(path))
          .digest('hex')
      : '';
    files[path] = `${info.mode} ${info.size} ${info.mtimeMs} ${hash}`;
  }
  return files;
}

/** Set up and locked, with the agent gone, so nothing else writes to the folder. */
async function settledAndLocked(): Promise<World> {
  const w = await loggedIn();
  await run(w, 'lock');
  await expect
    .poll(() =>
      stat(w.paths.socket).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
  await w.agentsStopped();
  w.hosts.length = 0;
  return w;
}

/** The folder didn't change, no agent started, nothing reached the server, nothing ran. */
function expectUntouched(w: World, before: object, after: object) {
  expect(after).toEqual(before);
  expect(w.launches()).toBe(1);
  expect(w.enclave.prompts).toBe(1);
  expect(w.hosts).toEqual([]);
  expect(w.execs).toEqual([]);
}

describe('keys login', () => {
  it('adds a CLI slot the web lists, keeps files private, and leaves Keys unlocked', async () => {
    const w = await loggedIn();
    const slot = await w.web
      .refresh()
      .then(() => w.web.getSnapshot().vault?.slots.find((s) => s.type === 'cli'));
    expect(slot?.label).toBe('CLI on test');
    const file = w.store.get(slotKey(slot?.slotId ?? ''));
    expect(file && isCliSlotFile(file)).toBe(true);
    // One prompt: the check after setup.
    expect(w.enclave.prompts).toBe(1);
    expect((await stat(w.paths.home)).mode & 0o777).toBe(0o700);
    for (const path of [w.paths.config, w.paths.access, w.paths.enclaveKey, w.paths.socket]) {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
    // Every request carried the service token.
    expect(w.clientIds.length).toBeGreaterThan(0);
    expect(w.clientIds.every((id) => id === 'client-id.access')).toBe(true);
    expect((await run(w, 'status')).err).toContain('Unlocked until');
  });

  it('refuses a wrong recovery key, and a refused service token', async () => {
    const w = await world();
    current = w;
    await w.web.setup('MacBook');
    w.pipe(TOKEN);
    w.answer('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA');
    expect((await run(w, 'login', '--url', URL_BASE)).code).toBe(EXIT.locked);
    w.refuseAccess(true);
    w.pipe(TOKEN);
    const refused = await run(w, 'login', '--url', URL_BASE);
    expect(refused.code).toBe(EXIT.setup);
    expect(refused.err).toContain('refused the service token');
  });

  it('needs --url, and shows an example', async () => {
    const w = await world();
    current = w;
    const result = await run(w, 'login');
    expect(result.code).toBe(EXIT.usage);
    expect(result.err).toContain('keys login --url https://');
  });

  it('refuses an http URL before asking for the token or sending anything', async () => {
    const w = await world();
    current = w;
    w.pipe(TOKEN);
    const result = await run(w, 'login', '--url', 'http://keys.test');
    expect(result.code).toBe(EXIT.usage);
    expect(result.err).toContain('needs an https:// URL');
    expect(w.hosts).toEqual([]);
    expect(await w.ctx.readStdin()).toBe(TOKEN);
  });

  it('keeps using the URL an existing setup saved', async () => {
    const w = await loggedIn();
    const saved = { ...JSON.parse(await readFile(w.paths.config, 'utf8')), url: OLD_DEFAULT_URL };
    await writeFile(w.paths.config, JSON.stringify(saved));
    await run(w, 'lock');
    w.hosts.length = 0;
    const listed = await run(w, 'ls');
    expect(listed.code, listed.err).toBe(EXIT.ok);
    expect(listed.out).toContain('Stripe');
    expect(w.hosts.length).toBeGreaterThan(0);
    expect(w.hosts.every((host) => host === new URL(OLD_DEFAULT_URL).host)).toBe(true);
  });

  it('says to set up on the web first when there is no vault', async () => {
    const w = await world();
    current = w;
    w.pipe(TOKEN);
    expect((await run(w, 'login', '--url', URL_BASE)).code).toBe(EXIT.setup);
  });
});

describe('reading', () => {
  it('gets a field by key or label, and fails clearly on unknown names', async () => {
    const w = await loggedIn();
    expect((await run(w, 'get', 'stripe', 'value')).out).toBe(`${STRIPE}\n`);
    expect((await run(w, 'get', 'Database', 'URL')).out).toBe('postgres://u:p@db/x\n');
    const missing = await run(w, 'get', 'Nope');
    expect(missing.code).toBe(EXIT.notFound);
    expect(missing.out).toBe('');
    expect((await run(w, 'get', 'Stripe', 'password')).code).toBe(EXIT.notFound);
  });

  it('lists and searches without values', async () => {
    const w = await loggedIn();
    const ls = await run(w, 'ls');
    expect(ls.out).toContain('Stripe');
    expect(ls.out).toContain('production');
    expect(ls.out).not.toContain(STRIPE);
    const found = await run(w, 'search', 'tag:splito', 'data');
    expect(found.out).toContain('Database');
    expect(found.out).not.toContain('Stripe');
    expect(found.out).not.toContain('postgres://');
  });

  it('prints .env lines for a tag and runs a command with them as env vars', async () => {
    const w = await loggedIn();
    const env = await run(w, 'env', '--tag', 'splito', '--env', 'production');
    expect(env.out).toContain('STRIPE=');
    expect(env.out).not.toContain('DATABASE');
    const ran = await run(w, 'run', '--tag', 'Splito', '--', 'printenv', 'STRIPE');
    expect(ran.code).toBe(0);
    expect(w.execs[0]?.command).toEqual(['printenv', 'STRIPE']);
    expect(Object.values(w.execs[0]?.env ?? {})).toContain(STRIPE);
    expect((await run(w, 'env', '--tag', 'nope')).code).toBe(EXIT.notFound);
  });

  it('runs a command with one named credential, not everything with its tag', async () => {
    const w = await loggedIn();
    const ran = await run(w, 'run', 'Stripe', '--', 'printenv', 'STRIPE');
    expect(ran.code).toBe(0);
    const env = w.execs.at(-1)?.env ?? {};
    expect(Object.values(env)).toContain(STRIPE);
    expect(Object.values(env).some((v) => v.startsWith('postgres://'))).toBe(false);
    expect((await run(w, 'run', 'Nope', '--', 'true')).code).toBe(EXIT.notFound);
    const both = await run(w, 'run', 'Stripe', '--tag', 'Splito', '--', 'true');
    expect(both.code).toBe(EXIT.usage);
  });

  it('skips risky names from an imported .env in run and env, unless allowed', async () => {
    const w = await loggedIn();
    const dotenv = join(w.paths.home, 'risky.env');
    await writeFile(dotenv, 'PATH=/planted\nNODE_OPTIONS=--planted\nGIT_TOKEN=git-token-value\n');
    const imported = await run(w, 'import', dotenv, '--tag', 'Risky', '--yes');
    expect(imported.code, imported.err).toBe(EXIT.ok);

    const command = ['--', 'node', '--allow-env', 'NODE_OPTIONS'];
    const ran = await run(w, 'run', '--tag', 'Risky', ...command);
    expect(ran.code).toBe(0);
    expect(w.execs.at(-1)).toEqual({
      command: command.slice(1),
      env: { GIT_TOKEN: 'git-token-value' },
    });
    expect(ran.err).toContain('Skipped PATH from');
    expect(ran.err).toContain('Skipped NODE_OPTIONS from');
    expect(ran.err).not.toContain('planted');
    expect(ran.out).toBe('');

    // The warnings stay off stdout, which gets piped into a file or a shell.
    for (const scope of [['--tag', 'Risky'], []]) {
      const env = await run(w, 'env', ...scope);
      expect(env.out).toContain('GIT_TOKEN=git-token-value\n');
      expect(env.out).not.toMatch(/PATH|NODE_OPTIONS|Skipped/);
      expect(env.err).toContain('Skipped PATH from');
    }

    await run(w, 'run', '--tag', 'Risky', '--allow-env', 'PATH', '--allow-env', 'X', '--', 'true');
    expect(w.execs.at(-1)?.env).toEqual({ GIT_TOKEN: 'git-token-value', PATH: '/planted' });
    const both = ['--allow-env', 'PATH', '--allow-env', 'NODE_OPTIONS'];
    const all = await run(w, 'env', '--tag', 'Risky', ...both);
    expect(all.out).toContain('PATH=/planted\nNODE_OPTIONS=--planted\n');
    expect(all.err).toBe('');
    const list = await run(w, 'env', '--tag', 'Risky', '--allow-env', 'PATH,NODE_OPTIONS');
    expect(list.code).toBe(EXIT.usage);
    expect(list.out).toBe('');
  });

  it('copies a value and clears it after the vault’s clipboard time', async () => {
    const w = await loggedIn();
    await w.web.save((draft) => {
      draft.settings.clipboardClearSeconds = 0;
    });
    const copied = await run(w, 'get', 'Stripe', 'value', '--copy');
    expect(copied.out).toBe('');
    expect(copied.err).toContain('Clears in 0 s');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(w.clipboard.text).toBe('');
  });
});

describe('writing', () => {
  it('saves a new version and creates a credential, merging with a web edit', async () => {
    const w = await loggedIn();
    w.pipe('sk_test_rotated\n');
    expect((await run(w, 'set', 'Stripe', 'value')).err).toContain('Saved Stripe value.');
    // The web saves meanwhile, from an older version: both edits must survive.
    await w.web.save((draft) => {
      draft.settings.expiryWarningDays = 14;
    });
    w.pipe('hunter2');
    const created = await run(w, 'set', 'Mail', 'password', '--kind', 'password');
    expect(created.err).toContain('Added Mail');
    await w.web.refresh();
    const vault = w.web.getSnapshot().vault;
    const byName = (name: string) =>
      Object.values(vault?.credentials ?? {}).find((c) => currentVersion(c).name === name);
    const stripe = byName('Stripe');
    expect(stripe && currentVersion(stripe).fields.value).toBe('sk_test_rotated');
    expect(stripe?.versions).toHaveLength(2);
    expect(byName('Mail') && currentVersion(byName('Mail')!).kind).toBe('password');
    expect(vault?.settings.expiryWarningDays).toBe(14);
    expect((await run(w, 'get', 'Mail', 'password')).out).toBe('hunter2\n');
  });

  it('refuses an empty value and a field the kind lacks', async () => {
    const w = await loggedIn();
    w.pipe('');
    expect((await run(w, 'set', 'Stripe', 'value')).code).toBe(EXIT.usage);
    w.pipe('x');
    expect((await run(w, 'set', 'Stripe', 'colour')).code).toBe(EXIT.usage);
  });
});

const versionAnswer = (vaultFormat: number) => () =>
  Response.json({ build: 'abc', vaultFormat } satisfies AppVersion);
const vaultSaves = (w: World) =>
  [...w.store.keys()].filter((key) => key.startsWith('vault/')).length;

describe('the deployed app’s vault format', () => {
  it('stops saves when the app is older than this CLI, and still reads', async () => {
    const w = await loggedIn();
    const before = vaultSaves(w);
    w.answerVersion(versionAnswer(VAULT_FORMAT - 1));
    w.pipe('sk_test_rotated\n');
    const set = await run(w, 'set', 'Stripe', 'value');
    expect(set.code).toBe(EXIT.usage);
    expect(set.err).toContain(APP_TOO_OLD);
    const tagged = await run(w, 'tag', 'Stripe', 'Payments');
    expect(tagged.code).toBe(EXIT.usage);
    expect(tagged.err).toContain(APP_TOO_OLD);
    expect(vaultSaves(w)).toBe(before);
    const read = await run(w, 'get', 'Stripe', 'value');
    expect(read.code, read.err).toBe(EXIT.ok);
    expect(read.out).toBe(`${STRIPE}\n`);
    expect((await run(w, 'ls')).code).toBe(EXIT.ok);
  });

  it('saves when the app writes the same format or a newer one', async () => {
    const w = await loggedIn();
    for (const format of [VAULT_FORMAT, VAULT_FORMAT + 1]) {
      w.answerVersion(versionAnswer(format));
      w.pipe(`sk_test_${format}\n`);
      const set = await run(w, 'set', 'Stripe', 'value');
      expect(set.code, set.err).toBe(EXIT.ok);
    }
  });

  it('counts an app with no /api/version as format 2, which this CLI writes', async () => {
    const w = await loggedIn();
    w.answerVersion(() => Response.json({ error: 'not-found' }, { status: 404 }));
    w.pipe('sk_test_rotated\n');
    const set = await run(w, 'set', 'Stripe', 'value');
    expect(FORMAT_BEFORE_VERSION_ENDPOINT).toBe(VAULT_FORMAT);
    expect(set.code, set.err).toBe(EXIT.ok);
  });

  it('asks the real Worker, which reports this build’s format', async () => {
    const w = await loggedIn();
    w.pipe('sk_test_rotated\n');
    expect((await run(w, 'set', 'Stripe', 'value')).code).toBe(EXIT.ok);
  });
});

const P8 =
  '-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg\n-----END PRIVATE KEY-----\n';

/** Adds an Apple key with a filled field and an attached `.p8` (bytes include a NUL). */
async function withAppleKey(w: World) {
  const bytes = new Uint8Array([...new TextEncoder().encode(P8), 0, 255]);
  const fileId = await w.web.putFile(bytes);
  await w.web.save((draft) => {
    const id = newId();
    draft.credentials[id] = {
      id,
      versions: [
        {
          versionId: newId(),
          parents: [],
          createdAt: new Date().toISOString(),
          kind: 'apple.p8',
          name: 'Apple Key',
          tags: [],
          notes: 'rotate me',
          fields: { key_id: 'ABC123DEF4' },
          files: {
            'AuthKey_ABC.p8': { id: fileId, size: bytes.length, type: 'application/x-pem' },
          },
          env: {},
        },
      ],
    };
  });
  return bytes;
}

/** The web's view of the credential called `name`, after a refresh. */
async function webCredential(w: World, name: string) {
  await w.web.refresh();
  const vault = w.web.getSnapshot().vault;
  const found = Object.values(vault?.credentials ?? {}).find(
    (c) => currentVersion(c).name === name,
  );
  return { vault, credential: found, version: found && currentVersion(found) };
}

describe('auditing without values', () => {
  it('show lists fields set or empty, files and notes length, never a value', async () => {
    const w = await loggedIn();
    await withAppleKey(w);
    const text = await run(w, 'show', 'stripe');
    expect(text.code).toBe(EXIT.ok);
    expect(text.out).toContain('API key or token (token)');
    expect(text.out).toMatch(/value\s+Token\s+set\s+secret/);
    expect(text.out).toMatch(/host\s+Host\s+empty/);
    expect(text.out).toContain('production');
    expect(text.out).not.toContain(STRIPE);
    const apple = await run(w, 'show', 'Apple Key', '--json');
    const detail: unknown = JSON.parse(apple.out);
    expect(detail).toMatchObject({
      kindId: 'apple.p8',
      notesLength: 9,
      files: [{ name: 'AuthKey_ABC.p8', type: 'application/x-pem' }],
    });
    expect(apple.out).not.toContain('ABC123DEF4');
    expect(apple.out).not.toContain('rotate me');
    expect(apple.out).not.toContain('PRIVATE KEY');
    expect((await run(w, 'show', 'nope')).code).toBe(EXIT.notFound);
  });

  it('show prints each field’s env name and where it comes from, never a value', async () => {
    const w = await loggedIn();
    await run(w, 'env-name', 'Database', 'url', 'PG_URL');
    await run(w, 'env-name', 'Stripe', 'host', 'STRIPE_HOST');
    const text = await run(w, 'show', 'Database');
    expect(text.out).toMatch(/url\s+URL\s+set\s+secret\s+PG_URL \(own\)/);
    expect(text.out).not.toContain('postgres://');
    const stripe = await run(w, 'show', 'Stripe');
    expect(stripe.out).toMatch(/value\s+Token\s+set\s+secret\s+STRIPE \(default\)/);
    expect(stripe.out).toMatch(/host\s+Host\s+empty\s+STRIPE_HOST \(own, not exported\)/);
    expect(stripe.out).not.toContain(STRIPE);
    const json: unknown = JSON.parse((await run(w, 'show', 'Database', '--json')).out);
    expect(json).toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({
          key: 'url',
          env: { name: 'PG_URL', source: 'own', exported: true },
        }),
      ]),
      envWarnings: [],
    });
  });

  it('get without a field lists the fields and prints no value', async () => {
    const w = await loggedIn();
    for (const argv of [
      ['get', 'Stripe'],
      ['get', 'Stripe', '--copy'],
    ]) {
      const result = await run(w, ...argv);
      expect(result.code).toBe(EXIT.usage);
      expect(result.out).toBe('');
      expect(result.err).toContain('Say which field');
      expect(result.err).toContain('value');
      expect(result.err).not.toContain(STRIPE);
    }
    expect(w.clipboard.text).toBe('');
  });

  it('tags lists names, icons, colours and counts, never a value', async () => {
    const w = await loggedIn();
    const text = await run(w, 'tags');
    expect(text.out).toMatch(/Splito\s+folder\s+lime\s+2 credentials/);
    expect(JSON.parse((await run(w, 'tags', '--json')).out)).toEqual([
      { name: 'Splito', icon: 'folder', colour: 'lime', count: 2 },
    ]);
    expect(text.out + text.err).not.toContain(STRIPE);
  });

  it('ambiguous names list the matches and exit 2; --id picks one', async () => {
    const w = await loggedIn();
    w.pipe('sk_test_staging');
    await run(w, 'set', 'Stripe Staging', 'value', '--kind', 'token');
    await run(w, 'rename', 'stripe staging', 'STRIPE');
    const both = await run(w, 'show', 'stripe');
    expect(both.code).toBe(EXIT.usage);
    const { credential } = await webCredential(w, 'STRIPE');
    expect(both.err).toContain(credential?.id ?? '?');
    expect(both.err).not.toContain('sk_test');
    const exact = await run(w, 'get', '--id', credential?.id ?? '', 'value');
    expect(exact.out).toBe('sk_test_staging\n');
    expect((await run(w, 'show', '--id', 'nope')).code).toBe(EXIT.notFound);
  });
});

describe('attached files', () => {
  it('writes raw bytes to a pipe, refuses a terminal, and writes --out at 0600', async () => {
    const w = await loggedIn();
    const bytes = await withAppleKey(w);
    w.output.bytes = [];
    expect((await run(w, 'get', 'apple key', '--file', 'authkey_abc.p8')).code).toBe(EXIT.ok);
    expect(w.output.bytes).toEqual([bytes]);

    w.terminal(true);
    w.output.bytes = [];
    const refused = await run(w, 'get', 'Apple Key', '--file', 'AuthKey_ABC.p8');
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.err).toContain('terminal');
    expect(w.output.bytes).toEqual([]);
    expect((await run(w, 'get', 'Apple Key', '--file', 'AuthKey_ABC.p8', '--force')).code).toBe(
      EXIT.ok,
    );
    expect(w.output.bytes).toEqual([bytes]);

    w.terminal(false);
    const out = join(w.paths.home, 'key.p8');
    expect((await run(w, 'get', 'Apple Key', '--file', 'AuthKey_ABC.p8', '--out', out)).code).toBe(
      EXIT.ok,
    );
    expect(new Uint8Array(await readFile(out))).toEqual(bytes);
    expect((await stat(out)).mode & 0o777).toBe(0o600);
    const again = await run(w, 'get', 'Apple Key', '--file', 'AuthKey_ABC.p8', '--out', out);
    expect(again.code).toBe(EXIT.usage);
    expect((await run(w, 'get', 'Apple Key', '--file', 'nope.p8')).code).toBe(EXIT.notFound);
  });
});

describe('tidying', () => {
  it('tags and untags by name, making a missing tag like the web does', async () => {
    const w = await loggedIn();
    const tagged = await run(w, 'tag', 'stripe', 'splito', 'Payments');
    expect(tagged.err).toContain('Tagged Stripe Payments. New tags: Payments.');
    const { vault, credential, version } = await webCredential(w, 'Stripe');
    const payments = vault?.tags.find((t) => t.name === 'Payments');
    expect(payments).toMatchObject({ icon: 'folder', colour: 'green' });
    expect(version?.tags).toContain(payments?.id);
    expect(credential?.versions).toHaveLength(2);
    // Nothing to do saves nothing.
    expect((await run(w, 'tag', 'Stripe', 'payments')).err).toContain('already has');
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(2);
    expect((await run(w, 'untag', 'Stripe', 'SPLITO')).err).toContain('Removed Splito');
    const after = await webCredential(w, 'Stripe');
    expect(after.version?.tags).toEqual([payments?.id]);
    expect(after.version?.fields.value).toBe(STRIPE);
    expect((await run(w, 'untag', 'Stripe', 'nope')).code).toBe(EXIT.notFound);
  });

  it('renames a credential as a new version', async () => {
    const w = await loggedIn();
    expect((await run(w, 'rename', 'stripe', 'Stripe Live')).err).toContain(
      'Renamed Stripe to Stripe Live.',
    );
    const { credential, version } = await webCredential(w, 'Stripe Live');
    expect(credential?.versions).toHaveLength(2);
    expect(version?.fields.value).toBe(STRIPE);
    expect((await run(w, 'rename', 'Stripe Live', ' ')).code).toBe(EXIT.usage);
  });

  it('changes the kind only when no filled field or file would be lost', async () => {
    const w = await loggedIn();
    await withAppleKey(w);
    const moved = await run(w, 'kind', 'Stripe', 'password');
    expect(moved.code).toBe(EXIT.ok);
    const stripe = await webCredential(w, 'Stripe');
    expect(stripe.version?.kind).toBe('password');
    expect(stripe.version?.fields).toEqual({ password: STRIPE });

    const lost = await run(w, 'kind', 'Database', 'apple.p8');
    expect(lost.code).toBe(EXIT.usage);
    expect(lost.err).toContain('URL');
    expect(lost.err).not.toContain('postgres://');
    expect((await webCredential(w, 'Database')).credential?.versions).toHaveLength(1);

    const apple = await run(w, 'kind', 'Apple Key', 'token');
    expect(apple.code).toBe(EXIT.usage);
    expect(apple.err).toContain('Key ID');
    expect(apple.err).toContain('AuthKey_ABC.p8');
    expect((await run(w, 'kind', 'Stripe', 'nonsense')).code).toBe(EXIT.usage);
  });

  it('sets and clears a field’s env name, saving nothing for a no-op', async () => {
    const w = await loggedIn();
    const set = await run(w, 'env-name', 'stripe', 'token', 'STRIPE_SECRET_KEY');
    expect(set.code, set.err).toBe(EXIT.ok);
    expect(set.err).toContain('Stripe’s Token now goes in STRIPE_SECRET_KEY.');
    const after = await webCredential(w, 'Stripe');
    expect(after.version?.env).toEqual({ value: 'STRIPE_SECRET_KEY' });
    expect(after.version?.fields.value).toBe(STRIPE);
    expect(after.credential?.versions).toHaveLength(2);
    expect((await run(w, 'env-name', 'Stripe', 'value', 'STRIPE_SECRET_KEY')).err).toContain(
      'already goes in',
    );
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(2);

    const cleared = await run(w, 'env-name', 'Stripe', 'value', '--clear');
    expect(cleared.err).toContain('It now uses the default, STRIPE.');
    expect((await webCredential(w, 'Stripe')).version?.env).toEqual({});
    expect((await run(w, 'env-name', 'Stripe', 'value', '--clear')).err).toContain(
      'has no env name of its own',
    );
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(3);

    expect((await run(w, 'env-name', 'Stripe', 'value', '1BAD')).code).toBe(EXIT.usage);
    const notField = await run(w, 'env-name', 'Stripe', 'password', 'X');
    expect(notField.code).toBe(EXIT.usage);
    expect(notField.err).toContain('has no password');
    expect((await run(w, 'env-name', 'Stripe', 'value')).code).toBe(EXIT.usage);
    expect((await run(w, 'env-name', 'Stripe', 'value', 'X', '--clear')).code).toBe(EXIT.usage);
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(3);
  });

  it('turns a field’s or file’s export off with --off; show and env leave it out', async () => {
    const w = await loggedIn();
    const off = await run(w, 'env-name', 'Stripe', 'value', '--off');
    expect(off.code, off.err).toBe(EXIT.ok);
    expect(off.err).toContain('Stripe’s Token isn’t exported now.');
    expect((await webCredential(w, 'Stripe')).version?.env).toEqual({ value: '' });
    expect((await run(w, 'env-name', 'Stripe', 'value', '--off')).err).toContain(
      'already isn’t exported',
    );
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(2);

    const text = await run(w, 'show', 'Stripe');
    expect(text.out).toMatch(/value\s+Token\s+set\s+secret\s+off \(own\)/);
    const json: unknown = JSON.parse((await run(w, 'show', 'Stripe', '--json')).out);
    expect(json).toMatchObject({
      fields: expect.arrayContaining([
        expect.objectContaining({
          key: 'value',
          env: { name: '', source: 'own', exported: false, off: true },
        }),
      ]),
      envWarnings: [],
    });
    const env = await run(w, 'env', '--tag', 'Splito');
    expect(env.out).not.toContain('STRIPE');
    expect(env.out).toContain('DATABASE_URL=');

    const cleared = await run(w, 'env-name', 'Stripe', 'value', '--clear');
    expect(cleared.err).toContain('It now uses the default, STRIPE.');
    expect((await run(w, 'env-name', 'Stripe', 'value', '--off', '--clear')).code).toBe(EXIT.usage);
    expect((await run(w, 'env-name', 'Stripe', 'value', 'X', '--off')).code).toBe(EXIT.usage);
    expect((await run(w, 'env-name', 'Stripe', 'value', '')).code).toBe(EXIT.usage);

    await withAppleKey(w);
    const file = await run(w, 'env-name', 'Apple Key', '--file', 'authkey_abc.p8', '--off');
    expect(file.code, file.err).toBe(EXIT.ok);
    expect((await webCredential(w, 'Apple Key')).version?.env).toEqual({
      '@file:AuthKey_ABC.p8': '',
    });
  });

  it('sets a file’s env name with --file, and works in agent mode', async () => {
    const w = await loggedIn();
    await withAppleKey(w);
    w.ctx.agentMode = true;
    const set = await run(w, 'env-name', 'Apple Key', '--file', 'authkey_abc.p8', 'ASC_KEY_PATH');
    expect(set.code, set.err).toBe(EXIT.ok);
    const { version } = await webCredential(w, 'Apple Key');
    expect(version?.env).toEqual({ '@file:AuthKey_ABC.p8': 'ASC_KEY_PATH' });
    expect((await run(w, 'env-name', 'Apple Key', '--file', 'nope', 'X')).code).toBe(EXIT.notFound);
  });

  it('renames and deletes tags with the web’s rules, merging with a web edit', async () => {
    const w = await loggedIn();
    await run(w, 'tag', 'Stripe', 'Payments');
    const taken = await run(w, 'tag-rename', 'payments', 'SPLITO');
    expect(taken.code).toBe(EXIT.usage);
    expect(taken.err).toContain('A tag already has this name.');
    expect((await run(w, 'tag-rename', 'payments', 'Billing')).err).toContain(
      'Renamed tag Payments to Billing.',
    );
    // The web saves meanwhile, from an older version: both edits must survive.
    await w.web.save((draft) => {
      draft.settings.expiryWarningDays = 14;
    });
    const deleted = await run(w, 'tag-delete', 'splito');
    expect(deleted.err).toContain('Deleted Splito. Removed it from 2 credentials.');
    const { vault, version } = await webCredential(w, 'Stripe');
    expect(vault?.tags.map((t) => t.name)).toEqual(['Billing']);
    expect(version?.tags).toEqual([vault?.tags[0]?.id]);
    expect(vault?.settings.expiryWarningDays).toBe(14);
    expect((await run(w, 'tag-delete', 'splito')).code).toBe(EXIT.notFound);
  });
});

function sha(data: string | Uint8Array) {
  return createHash('sha256').update(data).digest('hex');
}

describe('agent mode', () => {
  it('never prints a secret value or file bytes, and says what to use', async () => {
    const w = await loggedIn();
    await withAppleKey(w);
    w.ctx.agentMode = true;
    w.output.bytes = [];
    const refusals = [
      ['get', 'Stripe', 'value'],
      ['get', 'Stripe', 'Token'],
      ['get', 'Database', 'url'],
      ['get', 'Apple Key', '--file', 'AuthKey_ABC.p8'],
      ['get', 'Apple Key', '--file', 'AuthKey_ABC.p8', '--force'],
      ['env', '--tag', 'splito'],
    ];
    for (const argv of refusals) {
      const result = await run(w, ...argv);
      expect(result.code, argv.join(' ')).toBe(EXIT.usage);
      expect(result.err).toContain('Agents can’t print values.');
      expect(result.out + result.err).not.toContain(STRIPE);
      expect(result.out + result.err).not.toContain('postgres://');
    }
    expect(w.output.bytes).toEqual([]);
    // Non-secret fields still print; run still passes values to its command only.
    expect((await run(w, 'get', 'Apple Key', 'key_id')).out).toBe('ABC123DEF4\n');
    const ran = await run(w, 'run', '--tag', 'Splito', '--', 'printenv', 'STRIPE');
    expect(ran.code).toBe(0);
    expect(ran.out + ran.err).not.toContain(STRIPE);
  });

  it('allows --sha256, --out and --copy', async () => {
    const w = await loggedIn();
    const bytes = await withAppleKey(w);
    w.ctx.agentMode = true;
    const hashed = await run(w, 'get', 'Stripe', 'value', '--sha256');
    expect(hashed.out).toBe(`${sha(STRIPE)}\n`);
    expect(hashed.out + hashed.err).not.toContain(STRIPE);
    const fileHash = await run(w, 'get', 'Apple Key', '--file', 'AuthKey_ABC.p8', '--sha256');
    expect(fileHash.out).toBe(`${sha(bytes)}\n`);

    const out = join(w.paths.home, 'stripe.txt');
    const wrote = await run(w, 'get', 'Stripe', 'value', '--out', out);
    expect(wrote.out + wrote.err).not.toContain(STRIPE);
    expect(await readFile(out, 'utf8')).toBe(STRIPE);
    expect((await stat(out)).mode & 0o777).toBe(0o600);

    const envOut = join(w.paths.home, '.env');
    expect((await run(w, 'env', '--tag', 'splito', '--out', envOut)).out).toBe('');
    expect(await readFile(envOut, 'utf8')).toContain(STRIPE);
    expect((await stat(envOut)).mode & 0o777).toBe(0o600);

    expect((await run(w, 'get', 'Stripe', 'value', '--copy')).code).toBe(EXIT.ok);
    expect(w.clipboard.text).toBe(STRIPE);
    expect((await run(w, 'get', 'Stripe', 'value', '--copy', '--sha256')).code).toBe(EXIT.usage);
  });
});

describe('the hash of a short secret', () => {
  it('is refused in agent mode, where verify still compares it', async () => {
    const w = await loggedIn();
    w.pipe('4821');
    expect((await run(w, 'set', 'Sim PIN', 'value', '--kind', 'token')).code).toBe(EXIT.ok);
    const same = join(w.paths.home, 'pin.txt');
    const other = join(w.paths.home, 'other-pin.txt');
    await writeFile(same, '4821\n');
    await writeFile(other, '4822\n');
    // A person still gets it.
    expect((await run(w, 'get', 'Sim PIN', 'value', '--sha256')).out).toBe(`${sha('4821')}\n`);

    w.ctx.agentMode = true;
    const refused = await run(w, 'get', 'Sim PIN', 'value', '--sha256');
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.out).toBe('');
    expect(refused.err).toContain('keys verify "Sim PIN" value <path>');
    expect(refused.err).not.toContain('4821');
    expect(refused.err).not.toContain(sha('4821'));
    expect((await run(w, 'verify', 'Sim PIN', 'value', same)).out).toBe('MATCH\n');
    expect((await run(w, 'verify', 'Sim PIN', 'value', other)).out).toBe('DIFFERENT\n');

    w.ctx.agentMode = false;
    w.pipe('short');
    await run(w, 'notes', 'Sim PIN');
    w.ctx.agentMode = true;
    const notes = await run(w, 'get', 'Sim PIN', '--notes', '--sha256');
    expect(notes.code).toBe(EXIT.usage);
    expect(notes.err).toContain('--out <path>');
    expect(notes.err).not.toContain('short\n');

    // A field that isn't secret prints anyway, so its hash does too.
    await withAppleKey(w);
    const keyId = await run(w, 'get', 'Apple Key', 'key_id', '--sha256');
    expect(keyId.out).toBe(`${sha('ABC123DEF4')}\n`);
  });
});

describe('keys verify', () => {
  it('prints only MATCH or DIFFERENT, trimming text but not files', async () => {
    const w = await loggedIn();
    const bytes = await withAppleKey(w);
    w.ctx.agentMode = true;
    const same = join(w.paths.home, 'same.txt');
    const other = join(w.paths.home, 'other.txt');
    const key = join(w.paths.home, 'key.p8');
    await writeFile(same, `${STRIPE}\n`);
    await writeFile(other, 'sk_test_other');
    await writeFile(key, bytes);

    const match = await run(w, 'verify', 'Stripe', 'value', same);
    expect(match).toEqual({ code: EXIT.ok, out: 'MATCH\n', err: '' });
    const differ = await run(w, 'verify', 'Stripe', 'value', other);
    expect(differ).toEqual({ code: EXIT.failed, out: 'DIFFERENT\n', err: '' });
    expect((await run(w, 'verify', 'Apple Key', '--file', 'AuthKey_ABC.p8', key)).out).toBe(
      'MATCH\n',
    );
    // A file is compared byte for byte: an extra newline is a difference.
    await writeFile(key, new Uint8Array([...bytes, 10]));
    expect((await run(w, 'verify', 'Apple Key', '--file', 'AuthKey_ABC.p8', key)).out).toBe(
      'DIFFERENT\n',
    );
    expect((await run(w, 'verify', 'Stripe', 'value', join(w.paths.home, 'nope'))).code).toBe(
      EXIT.notFound,
    );
    expect((await run(w, 'verify', 'Stripe', same)).code).toBe(EXIT.usage);
  });
});

describe('the session agent', () => {
  it('locks on keys lock, then unlocks again with one prompt', async () => {
    const w = await loggedIn();
    expect((await run(w, 'lock')).err).toContain('Locked.');
    expect((await run(w, 'status')).err).toContain('Locked.');
    expect((await run(w, 'get', 'Stripe', 'value')).out).toBe(`${STRIPE}\n`);
    expect(w.enclave.prompts).toBe(2);
    await run(w, 'get', 'Database', 'url');
    expect(w.enclave.prompts).toBe(2);
  });

  it('locks an agent from another build before it acts, then retries once after a new unlock', async () => {
    const w = await loggedIn();
    await run(w, 'lock');
    // An agent started by the old build, then the CLI is updated under it.
    w.ctx.build = 'old-build';
    expect((await run(w, 'tags')).code).toBe(EXIT.ok);
    expect(w.enclave.prompts).toBe(2);
    w.ctx.build = TEST_BUILD;
    const off = await run(w, 'env-name', 'Stripe', 'value', '--off');
    expect(off.code, off.err).toBe(EXIT.ok);
    expect(off.err).toContain('Keys was running an older build. Locked it');
    expect(w.enclave.prompts).toBe(3);
    // The stale agent saved nothing: one new version, from the new agent.
    expect((await webCredential(w, 'Stripe')).credential?.versions).toHaveLength(2);
    expect((await run(w, 'tags')).err).not.toContain('older build');
    expect(w.enclave.prompts).toBe(3);
  });

  it('treats an older agent’s Unknown request. as stale', async () => {
    const w = await loggedIn();
    await run(w, 'lock');
    const old = createServer((socket) => {
      socket.once('data', (chunk) => {
        const isLock = String(chunk).includes('"op":"lock"');
        const reply = isLock
          ? { ok: true, result: { op: 'lock' } }
          : { ok: false, message: 'Unknown request.', code: EXIT.usage };
        socket.end(`${JSON.stringify(reply)}\n`);
        if (isLock) old.close();
      });
    });
    await new Promise<void>((resolve) => old.listen(w.paths.socket, resolve));
    const show = await run(w, 'show', 'Stripe');
    expect(show.code, show.err).toBe(EXIT.ok);
    expect(show.err).toContain('older build');
    expect(show.out).toContain('Stripe');
  });

  it('reads nothing while Keys can’t be reached, unlocked or locked', async () => {
    const w = await loggedIn();
    expect((await run(w, 'show', 'Stripe')).code).toBe(EXIT.ok);
    w.serverDown(true);
    const unlocked = await run(w, 'show', 'Stripe');
    expect(unlocked.code).toBe(EXIT.failed);
    expect(unlocked.err).toContain('Can’t reach Keys.');
    expect(unlocked.out).toBe('');
    await run(w, 'lock');
    const locked = await run(w, 'show', 'Stripe');
    expect(locked.code).toBe(EXIT.failed);
    expect(locked.err).toContain('Can’t reach Keys.');
    expect(locked.out).toBe('');
  });

  it('deletes the cache folder an earlier CLI left, and keeps the rest', async () => {
    const w = await loggedIn();
    await run(w, 'lock');
    await mkdir(w.paths.oldCache, { recursive: true });
    await writeFile(join(w.paths.oldCache, 'vault.age'), 'old');
    await run(w, '__after-update');
    await expect(stat(w.paths.oldCache)).rejects.toThrow('ENOENT');
    expect((await stat(w.paths.config)).isFile()).toBe(true);
    await mkdir(w.paths.oldCache, { recursive: true });
    expect((await run(w, 'show', 'Stripe')).code).toBe(EXIT.ok);
    await expect(stat(w.paths.oldCache)).rejects.toThrow('ENOENT');
  });

  it('after an update, locks a running agent and says so; silent when none runs', async () => {
    const w = await loggedIn();
    const first = await run(w, '__after-update');
    expect(first.err).toBe('Locked, so the new build unlocks next time.\n');
    expect((await run(w, 'status')).err).toContain('Locked.');
    expect((await run(w, '__after-update')).err).toBe('');
  });

  it('in idle mode, says when it locks and stops by itself once idle', async () => {
    const w = await loggedIn(60_000);
    await run(w, 'config', 'lock', 'idle');
    await run(w, 'tags');
    expect((await run(w, 'status')).err).toMatch(/^Unlocked\. Locks in 1 min\./);
    await run(w, 'lock');
    w.clock.time = Date.now();
    await run(w, 'tags');
    w.clock.time += 60_000;
    await ticks();
    expect((await run(w, 'status')).err).toContain('Locked.');
  });

  it('in idle mode, after sleeping past the idle limit, locks before serving a request', async () => {
    const w = await loggedIn(undefined, { ...IST_10AM }, HOUR);
    await run(w, 'config', 'lock', 'idle');
    await run(w, 'tags');
    expect(w.enclave.prompts).toBe(2);
    w.clock.time = IST_10AM.time + 11 * 60_000;
    const got = await run(w, 'get', 'Stripe', 'value');
    expect(got.out).toBe(`${STRIPE}\n`);
    expect(w.enclave.prompts).toBe(3);
    expect((await run(w, 'status')).err).toMatch(/^Unlocked\. Locks in 10 min\./);
  });

  it('exits 4 when the prompt is cancelled', async () => {
    const w = await loggedIn();
    await run(w, 'lock');
    w.enclave.cancel = true;
    const result = await run(w, 'get', 'Stripe', 'value');
    expect(result.code).toBe(EXIT.locked);
    expect(result.err).toContain('cancelled');
  });
});

/** Lets the test agents' 10 ms ticker run a few times. */
const ticks = () => new Promise((resolve) => setTimeout(resolve, 50));
const HOUR = 60 * 60_000;
const IST_10AM = { time: Date.parse('2026-12-07T10:00:00+05:30'), zone: 'Asia/Kolkata' };

describe('day mode', () => {
  it('stays unlocked until midnight, however long it’s idle', async () => {
    const w = await loggedIn(undefined, { ...IST_10AM });
    expect((await run(w, 'status')).err).toMatch(
      /^Unlocked until 12:00 am IST \(Tue 8 Dec\)\. Vault version/,
    );
    w.clock.time = IST_10AM.time + 13 * HOUR + 59 * 60_000;
    await ticks();
    expect((await run(w, 'get', 'Stripe', 'value')).out).toBe(`${STRIPE}\n`);
    expect(w.enclave.prompts).toBe(1);
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 12:00 am IST \(Tue 8 Dec\)\. /);
    w.clock.time = IST_10AM.time + 14 * HOUR;
    await ticks();
    expect((await run(w, 'status')).err).toContain('Locked.');
  });

  it('an unlock at 11:30 pm lasts until midnight the day after', async () => {
    const w = await loggedIn(undefined, {
      time: Date.parse('2026-12-07T23:30:00+05:30'),
      zone: 'Asia/Kolkata',
    });
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 12:00 am IST \(Wed 9 Dec\)\./);
  });

  it('after sleeping past the day end, locks before serving a request', async () => {
    // A ticker that never runs in the test: the request arrives first, as after a wake.
    const w = await loggedIn(undefined, { ...IST_10AM }, HOUR);
    w.clock.time = IST_10AM.time + 30 * HOUR;
    const got = await run(w, 'get', 'Stripe', 'value');
    expect(got.out).toBe(`${STRIPE}\n`);
    // Served by a new agent after a new unlock, not the one that slept.
    expect(w.enclave.prompts).toBe(2);
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 12:00 am IST \(Wed 9 Dec\)\./);
  });

  it('a time zone change counts from the new local time', async () => {
    const w = await loggedIn(undefined, { ...IST_10AM });
    w.clock.zone = 'Europe/London';
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 12:00 am GMT \(Tue 8 Dec\)\./);
    // Past midnight in India, but not yet in London.
    w.clock.time = Date.parse('2026-12-07T23:59:00Z');
    await ticks();
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 12:00 am GMT \(Tue 8 Dec\)\./);
    w.clock.time = Date.parse('2026-12-08T00:00:00Z');
    await ticks();
    expect((await run(w, 'status')).err).toContain('Locked.');
  });

  it('takes a custom day end', async () => {
    const w = await loggedIn(undefined, { ...IST_10AM });
    const set = await run(w, 'config', 'day-end', '23:30');
    expect(set.err).toBe('Locked so the new setting applies.\n');
    await run(w, 'tags');
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 11:30 pm IST\. /);
  });

  it('keeps a day end saved before', async () => {
    const w = await loggedIn(undefined, { ...IST_10AM });
    await run(w, 'config', 'day-end', '04:00');
    await run(w, 'config', 'lock', 'manual');
    expect((await run(w, 'config', 'lock', 'day')).out).toBe(
      'Lock: day. Stays unlocked until the day ends at 4:00 am.\n',
    );
    await run(w, 'tags');
    expect((await run(w, 'status')).err).toMatch(/^Unlocked until 4:00 am IST \(Tue 8 Dec\)\./);
  });
});

/** Unlocked in manual mode, on the test clock. */
async function manual() {
  const w = await loggedIn(undefined, { ...IST_10AM });
  await run(w, 'config', 'lock', 'manual');
  await run(w, 'tags');
  return w;
}

describe('manual mode', () => {
  it('stays unlocked for weeks, past the day end and the vault’s auto-lock', async () => {
    const w = await manual();
    const prompts = w.enclave.prompts;
    expect((await run(w, 'status')).err).toMatch(
      /^Unlocked until you run keys lock\. Vault version/,
    );
    w.clock.time = IST_10AM.time + 30 * 24 * HOUR;
    await ticks();
    expect((await run(w, 'get', 'Stripe', 'value')).out).toBe(`${STRIPE}\n`);
    expect(w.enclave.prompts).toBe(prompts);
    await run(w, 'lock');
    expect((await run(w, 'status')).err).toContain('Locked.');
  });

  it('is set and saved by keys config, without saving a day end', async () => {
    const w = await loggedIn();
    const set = await run(w, 'config', 'lock', 'manual');
    const text =
      'Lock: manual. Stays unlocked until you run keys lock, update Keys or restart this Mac.\nDay ends at 12:00 am (used in day mode).\n';
    expect(set.out).toBe(text);
    expect(set.err).toBe('Locked so the new setting applies.\n');
    expect((await run(w, 'config')).out).toBe(text);
    const saved: unknown = JSON.parse(await readFile(w.paths.config, 'utf8'));
    expect(saved).toMatchObject({ lock: 'manual' });
    expect(saved).not.toHaveProperty('dayEnd');
  });
});

/** Unlocked in `mode`, with a day end far enough off to see the slot check. */
async function unlockedIn(mode: 'day' | 'manual') {
  const w = await loggedIn(undefined, { ...IST_10AM });
  await run(w, 'config', 'day-end', '23:30');
  await run(w, 'config', 'lock', mode);
  await run(w, 'tags');
  return w;
}

async function removeSlot(w: World) {
  const config = await requireConfig(w.paths);
  w.store.delete(slotKey(config.slotId));
}

describe('the slot check', () => {
  it.each(['day', 'manual'] as const)(
    'in %s mode, locks once the slot is removed',
    async (mode) => {
      const w = await unlockedIn(mode);
      await removeSlot(w);
      w.clock.time = IST_10AM.time + SLOT_CHECK_MS - 1;
      await ticks();
      expect(w.slotChecks()).toBe(0);
      expect((await run(w, 'status')).err).toContain('Unlocked');
      w.clock.time = IST_10AM.time + SLOT_CHECK_MS;
      await ticks();
      expect((await run(w, 'status')).err).toContain('Locked.');
    },
  );

  it('checks once an hour while the slot is there', async () => {
    const w = await unlockedIn('manual');
    // A Mac that slept for a day checks once when it wakes, not once per missed hour.
    w.clock.time = IST_10AM.time + 24 * HOUR;
    await ticks();
    expect(w.slotChecks()).toBe(1);
    w.clock.time += SLOT_CHECK_MS;
    await ticks();
    expect(w.slotChecks()).toBe(2);
    expect((await run(w, 'status')).err).toContain('Unlocked');
  });

  it('never runs two checks at once', async () => {
    const w = await unlockedIn('manual');
    const late = Promise.withResolvers<Response>();
    w.answerObjects(() => late.promise);
    w.clock.time = IST_10AM.time + SLOT_CHECK_MS;
    await ticks();
    w.clock.time += SLOT_CHECK_MS;
    await ticks();
    expect(w.slotChecks()).toBe(1);
    late.resolve(new Response('late'));
  });

  it('stays unlocked with no usable answer, and asks again sooner', async () => {
    const w = await unlockedIn('manual');
    await removeSlot(w);
    w.clock.time = IST_10AM.time + SLOT_CHECK_MS;
    const stillUnlocked = async (checks: number) => {
      await ticks();
      expect(w.slotChecks()).toBe(checks);
      expect((await run(w, 'status')).err).toContain('Unlocked until you run keys lock.');
      w.clock.time = (w.clock.time ?? 0) + SLOT_RETRY_MS;
    };
    w.serverDown(true);
    await stillUnlocked(1);
    w.serverDown(false);
    w.answerObjects(() => new Response('down', { status: 503 }));
    await stillUnlocked(2);
    // A 404 that isn't the Keys API's own (a page from something in between).
    w.answerObjects(() => new Response('<html>', { status: 404 }));
    await stillUnlocked(3);
    w.answerObjects(undefined);
    w.refuseAccess(true);
    await stillUnlocked(4);
    w.refuseAccess(false);
    await ticks();
    expect((await run(w, 'status')).err).toContain('Locked.');
  });
});

describe('keys config', () => {
  it('shows the defaults', async () => {
    const w = await loggedIn();
    expect((await run(w, 'config')).out).toBe(
      'Lock: day. Stays unlocked until the day ends at 12:00 am.\n',
    );
  });

  it('changes a setting and locks a running agent; no change locks nothing', async () => {
    const w = await loggedIn();
    const idle = await run(w, 'config', 'lock', 'idle');
    expect(idle.code).toBe(EXIT.ok);
    expect(idle.err).toBe('Locked so the new setting applies.\n');
    expect(idle.out).toBe(
      'Lock: idle. Locks after 10 minutes without use.\nDay ends at 12:00 am (used in day mode).\n',
    );
    expect((await run(w, 'status')).err).toContain('Locked.');
    await run(w, 'tags');
    expect((await run(w, 'config', 'lock', 'idle')).err).toBe('');
    expect((await run(w, 'status')).err).toMatch(/^Unlocked\. Locks in/);
    await run(w, 'config', 'day-end', '5:15');
    expect(JSON.parse(await readFile(w.paths.config, 'utf8'))).toMatchObject({
      lock: 'idle',
      dayEnd: '05:15',
    });
  });

  it('refuses a bad mode or time with an example', async () => {
    const w = await loggedIn();
    const mode = await run(w, 'config', 'lock', 'never');
    expect(mode.code).toBe(EXIT.usage);
    expect(mode.err).toContain('Example: keys config lock manual');
    for (const time of ['24:00', '4am', '']) {
      const bad = await run(w, 'config', 'day-end', time);
      expect(bad.code).toBe(EXIT.usage);
      expect(bad.err).toContain('Example: keys config day-end 00:00');
    }
    expect((await run(w, 'config', 'day-end')).code).toBe(EXIT.usage);
    expect((await run(w, 'config', 'colour', 'blue')).code).toBe(EXIT.usage);
    expect((await run(w, 'config', 'lock', 'day', 'extra')).code).toBe(EXIT.usage);
  });
});

describe('removing the CLI', () => {
  it('logout removes local files; the web removes the slot without counting it as a passkey', async () => {
    const w = await loggedIn();
    const out = await run(w, 'logout', '--yes');
    expect(out.err).toContain('remove CLI on test in Keys Settings');
    expect((await run(w, 'status')).code).toBe(EXIT.setup);
    await w.web.refresh();
    const slot = w.web.getSnapshot().vault?.slots.find((s) => s.type === 'cli');
    // One passkey plus the CLI slot: the CLI slot can go, the passkey can't.
    await w.web.removeSlot(slot?.slotId ?? '');
    expect(w.store.has(slotKey(slot?.slotId ?? ''))).toBe(false);
    const passkey = w.web.getSnapshot().vault?.slots.find((s) => s.type === 'passkey');
    await expect(w.web.removeSlot(passkey?.slotId ?? '')).rejects.toThrow(LastPasskeyError);
  });

  it('keys <cmd> --help prints its usage and changes nothing, for every command', async () => {
    const w = await settledAndLocked();
    const before = await snapshot(w.paths.home);
    const commands = [...usageCommands(), 'version', '-v'];
    expect(commands).toEqual(expect.arrayContaining(['logout', 'config', 'run', '--version']));
    for (const command of commands) {
      for (const flag of ['--help', '-h']) {
        const out = await run(w, command, flag);
        const shown = command.startsWith('-') || command === 'version' ? '--version' : command;
        expect(out.code, `${command} ${flag}`).toBe(EXIT.ok);
        expect(out.out, `${command} ${flag}`).toMatch(new RegExp(`^Usage:\\n {2}${shown}\\b`));
      }
    }
    expectUntouched(w, before, await snapshot(w.paths.home));
  });

  it('keys <cmd> --bogus stops with exit 2 before doing anything, for every command', async () => {
    const w = await settledAndLocked();
    const before = await snapshot(w.paths.home);
    const runs = [...usageCommands(), 'version', '-v'].map((command) => [command, '--bogus']);
    runs.push(['run', '--tag', 'Splito', '--bogus', '--', 'echo', 'hi']);
    runs.push(['get', 'Stripe', 'value', '--copy', '--bogus']);
    runs.push(['logout', '--yes', '--bogus']);
    runs.push(['delete', 'Stripe', '--yes', '--bogus']);
    runs.push(['new', 'X', '--kind', 'token', '--from', 'x.json', '--bogus']);
    runs.push(['get', 'Stripe', '--notes', '--copy', '--bogus']);
    for (const argv of runs) {
      const out = await run(w, ...argv);
      expect(out.code, argv.join(' ')).toBe(EXIT.usage);
      expect(out.err, argv.join(' ')).toContain(
        `Unknown option --bogus. See keys ${argv[0]} --help.`,
      );
      expect(out.err, argv.join(' ')).not.toContain("'--'");
    }
    expectUntouched(w, before, await snapshot(w.paths.home));
  });

  it('commands that take no words refuse extra ones before doing anything', async () => {
    const w = await settledAndLocked();
    const before = await snapshot(w.paths.home);
    const runs = [
      ['ls', 'Stripe'],
      ['tags', 'x'],
      ['gen', 'x'],
      ['env', '--tag', 'Splito', 'x'],
      ['run', '--tag', 'Splito', 'x', '--', 'echo'],
      ['lock', 'now'],
      ['status', 'now'],
      ['logout', 'now'],
      ['logout', '--yes', 'now'],
      ['login', '--url', URL_BASE, 'x'],
      ['update', 'now'],
      ['--version', 'x'],
      ['config', 'lock', 'day', 'x'],
      ['show', 'Stripe', 'x'],
      ['tag-delete', 'Splito', 'x'],
      ['new', 'X', 'y', '--kind', 'token'],
      ['unset', 'Stripe', 'value', 'x'],
      ['notes', 'Stripe', 'x'],
      ['notes', 'Stripe', '--clear', 'x'],
      ['expiry', 'Stripe', '2027-01-01', 'x'],
      ['expiry', 'Stripe', '--clear', 'x'],
      ['expiry', 'Stripe', '--read', 'x'],
      ['environment', 'Stripe', 'production', 'x'],
      ['environment', 'Stripe', '--clear', 'x'],
      ['attach', 'Stripe', 'a', 'b'],
      ['detach', 'Stripe', 'a', 'b'],
      ['file-rename', 'Stripe', 'a', 'b', 'c'],
      ['delete', 'Stripe', 'x'],
      ['delete', 'Stripe', '--yes', 'x'],
      ['restore', 'Stripe', 'x'],
    ];
    for (const argv of runs) {
      expect((await run(w, ...argv)).code, argv.join(' ')).toBe(EXIT.usage);
    }
    expect((await run(w, 'status', 'now')).err).toContain(
      "keys status doesn't take now. See keys status --help.",
    );
    expect((await run(w, 'run', '--tag', 'Splito', 'x', '--', 'echo')).err).toContain(
      "keys run doesn't take x. See keys run --help.",
    );
    expect((await run(w, 'config', 'lock', 'day', 'x')).err).toContain(
      "keys config doesn't take x. See keys config --help.",
    );
    expectUntouched(w, before, await snapshot(w.paths.home));
  });

  it('run passes --help after -- to its command', async () => {
    const w = await loggedIn();
    const out = await run(w, 'run', '--tag', 'Splito', '--', 'sh', '-c', 'echo --help');
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(out.out).toBe('');
    expect(w.execs).toHaveLength(1);
    expect(w.execs[0]?.command).toEqual(['sh', '-c', 'echo --help']);
  });

  it('logout without --yes refuses without a terminal, and keeps the setup', async () => {
    const w = await loggedIn();
    const refused = await run(w, 'logout');
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.err).toContain('keys logout removes this Mac’s setup. Add --yes to confirm.');
    for (const path of [w.paths.config, w.paths.access, w.paths.enclaveKey, w.paths.socket]) {
      await expect(stat(path)).resolves.toBeDefined();
    }
    expect((await run(w, 'status')).err).toContain('Unlocked until');
  });

  it('logout in a terminal asks, and only y or yes goes ahead', async () => {
    const w = await loggedIn();
    w.interactiveTerminal(true);
    for (const answer of ['', 'n', 'no', 'yep']) {
      w.answer(answer);
      const kept = await run(w, 'logout');
      expect(kept.code, answer).toBe(EXIT.locked);
      expect(kept.err).toContain('Kept this Mac’s setup.');
      await expect(stat(w.paths.config)).resolves.toBeDefined();
    }
    w.answer(' YES ');
    expect((await run(w, 'logout')).code).toBe(EXIT.ok);
    expect((await run(w, 'status')).code).toBe(EXIT.setup);
  });

  it('agents can never log out, even with --yes or in a terminal, and the setup stays', async () => {
    const w = await loggedIn();
    w.interactiveTerminal(true);
    w.ctx.agentMode = true;
    for (const argv of [['logout'], ['logout', '--yes']]) {
      const out = await run(w, ...argv);
      expect(out.code, argv.join(' ')).toBe(EXIT.usage);
      expect(out.err, argv.join(' ')).toContain(
        'Agents can’t log out. Run keys logout yourself in a terminal.',
      );
    }
    for (const path of [w.paths.config, w.paths.access, w.paths.enclaveKey, w.paths.socket]) {
      await expect(stat(path)).resolves.toBeDefined();
    }
    w.ctx.agentMode = false;
    expect((await run(w, 'status')).err).toContain('Unlocked until');
  });

  it('the locked web counts passkeys only', async () => {
    const w = await loggedIn();
    w.web.lock();
    const status = w.web.getSnapshot().status;
    expect(status).toEqual({ kind: 'locked', passkeys: 1, hasRecovery: true });
  });
});

/** A web device with a vault, half way through replacing its recovery key. */
async function halfDone() {
  const w = await world();
  current = w;
  await w.web.start();
  const { recoveryKey: oldKey } = await w.web.setup('MacBook');
  const { recoveryKey: newKey } = await w.web.startRecoveryReplacement();
  const login = (key: string) => {
    w.pipe(TOKEN);
    w.answer(key);
    return run(w, 'login', '--url', URL_BASE, '--label', 'CLI on test');
  };
  return { w, oldKey, newKey, login };
}

describe('a replaced recovery key', () => {
  it('logs in with the new key only, and the old one is refused', async () => {
    const { w, oldKey, newKey, login } = await halfDone();
    await w.web.finishRecoveryReplacement(newKey);
    expect((await login(oldKey)).code).toBe(EXIT.locked);
    const { code, err } = await login(newKey.replaceAll('-', '\u2013'));
    expect(code, err).toBe(EXIT.ok);
    const slots = await run(w, 'slots');
    expect(slots.out).toContain('recovery key');
    expect(slots.out).not.toMatch(/unknown/i);
  });

  it('logs in with either key while the replacement is unfinished', async () => {
    const { w, oldKey, newKey, login } = await halfDone();
    const old = w.store.get(RECOVERY_KEY)!;
    await w.web.finishRecoveryReplacement(newKey);
    w.store.set(`${WAITING_RECOVERY_PREFIX}${newId()}.age`, w.store.get(RECOVERY_KEY)!);
    w.store.set(RECOVERY_KEY, old);
    for (const key of [oldKey, newKey]) {
      const { code, err } = await login(key);
      expect(code, err).toBe(EXIT.ok);
      w.interactiveTerminal(true);
      w.answer('yes');
      expect((await run(w, 'logout')).code).toBe(EXIT.ok);
    }
  });
});

describe('stopping the agent', () => {
  it('leaves no temp file behind after a quick lock', async () => {
    const w = await settledAndLocked();
    const files = Object.keys(await snapshot(w.paths.home));
    expect(files.filter((path) => path.endsWith('.tmp'))).toEqual([]);
  });
});
