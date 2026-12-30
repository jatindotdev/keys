import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { currentVersion, heads } from '@/core/merge';
import type { CredentialVersion, VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
import { parseTotp } from '@/core/totp';

import { RECOVERY_KEY } from '../shared/objects';
import { EXIT } from './errors';
import { main } from './main';
import { URL_BASE, world } from './test/harness';

/**
 * `keys ls` views, history and revert, rotate, provider, tag-new and tag-edit, env for
 * one or every credential, the full generator, slots, totp and backup, against the real
 * Worker in process (`test/harness.ts`, a temp `KEYS_HOME`).
 */

const TOKEN = 'client-id.access\nclient-secret-value\n';
const STRIPE = 'sk_test_51NcCLIexample000000000000';
const DB_URL = 'postgres://u:p@db/x';
const PASSWORD = 'hunter2-not-real';
/** RFC 6238's test seed, base32. */
const SEED = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const DAY_MS = 24 * 60 * 60 * 1000;

type World = Awaited<ReturnType<typeof world>>;
let current: World | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

type Seed = Omit<CredentialVersion, 'versionId' | 'parents' | 'createdAt' | 'tags' | 'env'> & {
  createdAt?: string;
};

/** A web device makes the vault with Stripe, Database and a Login (tagged Splito), then the CLI logs in. */
async function loggedIn(extra: Seed[] = []) {
  const w = await world();
  current = w;
  const { recoveryKey } = await w.web.setup('MacBook');
  await w.web.save((draft: VaultDoc) => {
    const tagId = newId();
    draft.tags.push({ id: tagId, name: 'Splito', icon: 'folder', colour: 'lime' });
    const seeds: Seed[] = [
      {
        kind: 'token',
        name: 'Stripe',
        environment: 'production',
        notes: '',
        fields: { value: STRIPE },
        files: {},
      },
      { kind: 'database.url', name: 'Database', notes: '', fields: { url: DB_URL }, files: {} },
      {
        kind: 'login',
        name: 'Console',
        notes: '',
        fields: { login: 'me', password: PASSWORD, totp: SEED },
        files: {},
      },
      ...extra,
    ];
    for (const { createdAt, ...seed } of seeds) {
      const id = newId();
      draft.credentials[id] = {
        id,
        versions: [
          {
            ...seed,
            versionId: newId(),
            parents: [],
            createdAt: createdAt ?? new Date().toISOString(),
            tags: [tagId],
            env: {},
          },
        ],
      };
    }
  });
  w.pipe(TOKEN);
  w.answer(recoveryKey);
  const code = await main(['login', '--url', URL_BASE, '--label', 'CLI on test'], w.ctx);
  expect(code, w.output.err).toBe(EXIT.ok);
  return w;
}

async function run(w: World, ...argv: string[]) {
  w.output.out = '';
  w.output.err = '';
  const code = await main(argv, w.ctx);
  return { code, out: w.output.out, err: w.output.err };
}

async function webCredential(w: World, name: string) {
  await w.web.refresh();
  const vault = w.web.getSnapshot().vault;
  const found = Object.values(vault?.credentials ?? {}).find(
    (c) => currentVersion(c).name === name,
  );
  return { vault, credential: found, version: found && currentVersion(found) };
}

async function vaultVersion(w: World) {
  await w.web.refresh();
  return w.web.getSnapshot().version;
}

/** Nothing secret in what a command printed. */
function noValues(text: string) {
  expect(text).not.toContain(STRIPE);
  expect(text).not.toContain(DB_URL);
  expect(text).not.toContain(PASSWORD);
  expect(text).not.toContain(SEED);
}

describe('keys ls views', () => {
  it('lists expiring, rotation due, edited in two places and deleted, as the web does', async () => {
    const now = Date.now();
    const w = await loggedIn([
      {
        kind: 'token',
        name: 'Soon',
        notes: '',
        fields: { value: 'a' },
        files: {},
        expiresAt: new Date(now + 5 * DAY_MS).toISOString(),
      },
      {
        kind: 'token',
        name: 'Later',
        notes: '',
        fields: { value: 'b' },
        files: {},
        expiresAt: new Date(now + 100 * DAY_MS).toISOString(),
      },
      {
        kind: 'token',
        name: 'Old',
        notes: '',
        fields: { value: 'c' },
        files: {},
        rotateEveryDays: 30,
        createdAt: new Date(now - 40 * DAY_MS).toISOString(),
      },
      { kind: 'token', name: 'Gone', notes: '', fields: { value: 'd' }, files: {}, deleted: true },
    ]);
    // Two devices edit Database from the same version: two heads.
    await w.web.save((draft) => {
      const c = Object.values(draft.credentials).find((x) => currentVersion(x).name === 'Database');
      if (!c) return;
      const base = currentVersion(c);
      for (const name of ['Database A', 'Database B']) {
        c.versions.push({ ...base, name, versionId: newId(), parents: [base.versionId] });
      }
    });

    const expiring = await run(w, 'ls', '--expiring');
    expect(expiring.out).toMatch(/Soon\s+API key or token\s+Splito\s+expires in 5 days/);
    expect(expiring.out).not.toContain('Later');
    const rotation = await run(w, 'ls', '--rotation');
    expect(rotation.out).toMatch(/Old .*rotation was due 10 days ago/);
    expect(rotation.out).not.toContain('Stripe');
    const conflicts = await run(w, 'ls', '--conflicts');
    expect(conflicts.out).toContain('edited in 2 places');
    const deleted = await run(w, 'ls', '--deleted', '--ids');
    expect(deleted.out).toMatch(/\S+\s+Gone\s+API key or token/);
    expect((await run(w, 'ls')).out).not.toContain('Gone');
    const json = JSON.parse((await run(w, 'ls', '--expiring', '--json')).out);
    expect(json).toEqual([expect.objectContaining({ name: 'Soon', expiresInDays: 5 })]);
    for (const out of [expiring, rotation, conflicts, deleted]) noValues(out.out + out.err);

    const two = await run(w, 'ls', '--expiring', '--deleted');
    expect(two.code).toBe(EXIT.usage);
    expect((await run(w, 'search', 'x', '--expiring')).code).toBe(EXIT.usage);
  });

  it('says when a view is empty', async () => {
    const w = await loggedIn();
    expect((await run(w, 'ls', '--conflicts')).err).toContain('Nothing was edited in two places.');
  });

  it('filters by environment with --env, like the web’s filter, in ls, search and the views', async () => {
    const w = await loggedIn([
      {
        kind: 'token',
        name: 'Staging Stripe',
        environment: 'staging',
        notes: '',
        fields: { value: 'e' },
        files: {},
        expiresAt: new Date(Date.now() + 5 * DAY_MS).toISOString(),
      },
    ]);
    const prod = await run(w, 'ls', '--env', 'prod');
    expect(prod.code, prod.err).toBe(EXIT.ok);
    expect(prod.out).toMatch(/^Stripe\s+API key or token\s+Splito\s+production/);
    expect(prod.out).not.toContain('Database');
    expect(prod.out).not.toContain('Staging');
    noValues(prod.out + prod.err);

    const json = JSON.parse((await run(w, 'ls', '--env', 'staging', '--json')).out);
    expect(json.map((s: { name: string }) => s.name)).toEqual(['Staging Stripe']);
    expect((await run(w, 'search', 'stripe', '--env', 'staging')).out).not.toMatch(/^Stripe\s/m);
    expect((await run(w, 'ls', '--expiring', '--env', 'staging')).out).toContain('Staging Stripe');
    expect((await run(w, 'ls', '--expiring', '--env', 'production')).err).toContain(
      'Nothing expires soon in production.',
    );
    expect((await run(w, 'ls', '--env', 'test')).err).toContain('Nothing is set to test.');
    const wrong = await run(w, 'ls', '--env', 'moon');
    expect(wrong.code).toBe(EXIT.usage);
    expect(wrong.err).toContain('isn’t an environment');
  });
});

describe('keys history and revert', () => {
  it('lists versions with field names, never values, and reverts to one as a new version', async () => {
    const w = await loggedIn();
    expect((await run(w, 'rename', 'Stripe', 'Stripe Live')).code).toBe(EXIT.ok);
    w.pipe('sk_test_new_value_000');
    expect((await run(w, 'set', 'Stripe Live', 'value')).code).toBe(EXIT.ok);

    const shown = await run(w, 'history', 'stripe live');
    expect(shown.code).toBe(EXIT.ok);
    expect(shown.out).toContain('Stripe Live: 3 versions');
    expect(shown.out).toMatch(/3 .* Edited \(current\)\n {3}Changed Token\./);
    expect(shown.out).toContain('Renamed from “Stripe” to “Stripe Live”.');
    expect(shown.out).toMatch(/1 .* Created\n {3}API key or token in Splito\./);
    noValues(shown.out + shown.err);
    expect(shown.out).not.toContain('sk_test_new');
    const json = JSON.parse((await run(w, 'history', 'Stripe Live', '--json')).out);
    expect(json.versions.map((v: { number: number }) => v.number)).toEqual([3, 2, 1]);

    expect((await run(w, 'revert', 'Stripe Live', '1')).err).toContain(
      'Restored version 1 of Stripe.',
    );
    const after = await webCredential(w, 'Stripe');
    expect(after.version?.fields.value).toBe(STRIPE);
    expect(after.credential?.versions).toHaveLength(4);

    // Already the current content: nothing saved.
    const before = await vaultVersion(w);
    expect((await run(w, 'revert', 'Stripe', '1')).err).toContain('already holds version 1');
    expect(await vaultVersion(w)).toBe(before);
    expect((await run(w, 'revert', 'Stripe', '9')).code).toBe(EXIT.notFound);
    expect((await run(w, 'revert', 'Stripe')).code).toBe(EXIT.usage);
  });

  it('keeps one of two edits, settling the conflict like the web’s Keep this one', async () => {
    const w = await loggedIn();
    await w.web.save((draft) => {
      const c = Object.values(draft.credentials).find((x) => currentVersion(x).name === 'Database');
      if (!c) return;
      const base = currentVersion(c);
      c.versions.push(
        {
          ...base,
          name: 'Database A',
          versionId: newId(),
          parents: [base.versionId],
          createdAt: new Date(Date.parse(base.createdAt) + 1).toISOString(),
        },
        {
          ...base,
          name: 'Database B',
          versionId: newId(),
          parents: [base.versionId],
          createdAt: new Date(Date.parse(base.createdAt) + 2).toISOString(),
        },
      );
    });
    const { credential } = await webCredential(w, 'Database B');
    const shown = await run(w, 'history', '--id', credential?.id ?? '');
    expect(shown.out, shown.err).toContain('Edited in two places.');
    expect(shown.out).toContain('(other edit)');
    expect((await run(w, 'revert', '--id', credential?.id ?? '', '2')).err).toContain(
      'Kept version 2 of Database A.',
    );
    const after = await webCredential(w, 'Database A');
    expect(after.credential && heads(after.credential)).toHaveLength(1);
    expect((await run(w, 'ls', '--conflicts')).err).toContain('Nothing');
  });

  it('works on a deleted credential and brings a version back', async () => {
    const w = await loggedIn([
      { kind: 'token', name: 'Gone', notes: '', fields: { value: 'x' }, files: {} },
    ]);
    await w.web.save((draft) => {
      const c = Object.values(draft.credentials).find((x) => currentVersion(x).name === 'Gone');
      if (!c) return;
      const base = currentVersion(c);
      c.versions.push({
        ...base,
        deleted: true,
        versionId: newId(),
        parents: [base.versionId],
        createdAt: new Date(Date.parse(base.createdAt) + 1).toISOString(),
      });
    });
    expect((await run(w, 'history', 'Gone')).out).toMatch(/2 .* Deleted \(current\)/);
    expect((await run(w, 'revert', 'Gone', '2')).code).toBe(EXIT.usage);
    expect((await run(w, 'revert', 'Gone', '1')).code).toBe(EXIT.ok);
    expect((await webCredential(w, 'Gone')).version?.deleted).toBe(false);
  });
});

describe('rotation, provider and tags', () => {
  it('rotate takes the web’s intervals, turns off, and saves nothing for a no-op', async () => {
    const w = await loggedIn();
    expect((await run(w, 'rotate', 'Stripe', '90')).err).toContain('every 90 days');
    expect((await webCredential(w, 'Stripe')).version?.rotateEveryDays).toBe(90);
    const before = await vaultVersion(w);
    expect((await run(w, 'rotate', 'Stripe', '90')).err).toContain('already');
    expect(await vaultVersion(w)).toBe(before);
    const bad = await run(w, 'rotate', 'Stripe', '45');
    expect(bad.code).toBe(EXIT.usage);
    expect(bad.err).toContain('30, 60, 90, 180, 365');
    expect((await run(w, 'rotate', 'Stripe', '90', '--off')).code).toBe(EXIT.usage);
    expect((await run(w, 'rotate', 'Stripe', '--off')).err).toContain('Turned off');
    expect((await webCredential(w, 'Stripe')).version?.rotateEveryDays).toBeUndefined();
    expect((await run(w, 'rotate', 'Database', '30')).code).toBe(EXIT.ok);
  });

  it('provider picks one the web offers for the kind; show prints it and its link', async () => {
    const w = await loggedIn();
    const several = await run(w, 'provider', 'Stripe', 'stripe');
    expect(several.code).toBe(EXIT.usage);
    expect(several.err).toContain('stripe/secret-key');
    expect((await run(w, 'provider', 'Stripe', 'nope')).code).toBe(EXIT.usage);
    expect((await run(w, 'provider', 'Stripe', 'Stripe/Secret key')).err).toContain(
      'Stripe is now a Stripe secret key.',
    );
    const version = (await webCredential(w, 'Stripe')).version;
    expect(version).toMatchObject({ provider: 'stripe', providerCredential: 'secret-key' });
    const shown = await run(w, 'show', 'Stripe');
    expect(shown.out).toMatch(/provider\s+Stripe secret key/);
    expect(shown.out).toMatch(/rotate at\s+https:\/\/dashboard\.stripe\.com\/apikeys/);
    expect((await run(w, 'provider', 'Stripe', 'stripe/secret-key')).err).toContain('already');
    expect((await run(w, 'provider', 'Stripe', '--clear')).err).toContain('Removed');
    expect((await webCredential(w, 'Stripe')).version?.provider).toBeUndefined();
  });

  it('tag-new and tag-edit use the web’s icons and colours and makeTag’s rules', async () => {
    const w = await loggedIn();
    expect((await run(w, 'tag-new', 'Payments')).err).toContain(
      'Made tag Payments (folder, green).',
    );
    expect((await run(w, 'tag-new', 'payments')).code).toBe(EXIT.usage);
    expect((await run(w, 'tag-new', 'Cloud', '--icon', 'cloud', '--colour', 'sky')).code).toBe(
      EXIT.ok,
    );
    expect((await run(w, 'tag-new', 'X', '--icon', 'nope')).code).toBe(EXIT.usage);
    expect((await run(w, 'tag-new', 'X', '--colour', 'red')).code).toBe(EXIT.usage);
    expect((await run(w, 'tag-edit', 'Splito')).code).toBe(EXIT.usage);
    expect((await run(w, 'tag-edit', 'splito', '--icon', 'rocket')).err).toContain(
      'Splito is now rocket, lime.',
    );
    const before = await vaultVersion(w);
    expect((await run(w, 'tag-edit', 'Splito', '--colour', 'lime')).err).toContain('already');
    expect(await vaultVersion(w)).toBe(before);
    expect((await run(w, 'tag-edit', 'Nope', '--colour', 'lime')).code).toBe(EXIT.notFound);
    const tags = (await webCredential(w, 'Stripe')).vault?.tags;
    expect(tags?.map((t) => [t.name, t.icon, t.colour])).toEqual([
      ['Splito', 'rocket', 'lime'],
      ['Payments', 'folder', 'green'],
      ['Cloud', 'cloud', 'sky'],
    ]);
  });
});

describe('keys env scopes', () => {
  it('prints one credential’s lines, or every credential’s; agents need --out', async () => {
    const w = await loggedIn();
    const one = await run(w, 'env', 'Stripe');
    expect(one.out).toContain(STRIPE);
    expect(one.out).not.toContain(DB_URL);
    const all = await run(w, 'env');
    expect(all.out).toContain(STRIPE);
    expect(all.out).toContain(DB_URL);
    const prod = await run(w, 'env', '--env', 'production');
    expect(prod.out).toContain(STRIPE);
    expect(prod.out).not.toContain(DB_URL);
    expect((await run(w, 'env', 'Stripe', '--tag', 'Splito')).code).toBe(EXIT.usage);
    expect((await run(w, 'env', 'Stripe', 'x')).code).toBe(EXIT.usage);
    expect((await run(w, 'env', 'Nope')).code).toBe(EXIT.notFound);
    w.ctx.agentMode = true;
    for (const argv of [['env', 'Stripe'], ['env']]) {
      const refused = await run(w, ...argv);
      expect(refused.code).toBe(EXIT.usage);
      noValues(refused.out + refused.err);
    }
    const out = join(w.paths.home, 'one.env');
    expect((await run(w, 'env', 'Stripe', '--out', out)).code).toBe(EXIT.ok);
    expect(await readFile(out, 'utf8')).toContain(STRIPE);
  });
});

describe('keys gen', () => {
  it('takes the web generator’s options', async () => {
    const w = await loggedIn();
    const digits = await run(w, 'gen', '--length', '12', '--no-letters', '--no-symbols');
    expect(digits.out).toMatch(/^\d{12}\n$/);
    const calm = await run(w, 'gen', '--avoid-look-alikes', '--no-symbols', '--length', '64');
    expect(calm.out).not.toMatch(/[0Oo1lI]/);
    const phrase = await run(
      w,
      'gen',
      '--words',
      '4',
      '--separator',
      '.',
      '--capitalize',
      '--digit',
    );
    expect(phrase.out).toMatch(/^([A-Z][a-z]*\d?\.){3}[A-Z][a-z]*\d?\n$/);
    expect(phrase.out.match(/\d/g)).toHaveLength(1);
    for (const argv of [
      ['gen', '--capitalize'],
      ['gen', '--words', '4', '--length', '20'],
      ['gen', '--length', '4'],
      ['gen', '--words', '20'],
      ['gen', '--no-letters', '--no-digits', '--no-symbols'],
    ]) {
      expect((await run(w, ...argv)).code, argv.join(' ')).toBe(EXIT.usage);
    }
  });
});

describe('strict arguments', () => {
  it('the new commands refuse extra words and save nothing', async () => {
    const w = await loggedIn();
    const before = await vaultVersion(w);
    const runs = [
      ['history', 'Stripe', 'x'],
      ['revert', 'Stripe', '1', 'x'],
      ['rotate', 'Stripe', '90', 'x'],
      ['provider', 'Stripe', 'stripe/secret-key', 'x'],
      ['tag-new', 'A', 'B'],
      ['tag-edit', 'Splito', 'x', '--icon', 'cloud'],
      ['totp', 'Console', 'x'],
      ['slots', 'x'],
      ['backup', '--out', join(w.paths.home, 'b.tar'), 'x'],
      ['gen', '--words', '4', 'x'],
      ['ls', '--deleted', 'x'],
    ];
    for (const argv of runs) {
      const result = await run(w, ...argv);
      expect(result.code, argv.join(' ')).toBe(EXIT.usage);
      expect(result.out, argv.join(' ')).toBe('');
    }
    expect((await run(w, 'slots', 'x')).err).toContain("keys slots doesn't take x.");
    expect(await vaultVersion(w)).toBe(before);
    await expect(stat(join(w.paths.home, 'b.tar'))).rejects.toThrow('ENOENT');
  });
});

describe('keys slots, totp and backup', () => {
  it('slots lists passkeys, Macs and the recovery key, no secrets', async () => {
    const w = await loggedIn();
    const shown = await run(w, 'slots');
    expect(shown.out).toMatch(/passkey\s+MacBook\s+added \d{4}-\d{2}-\d{2}/);
    expect(shown.out).toMatch(/Mac\s+CLI on test/);
    expect(shown.out).toMatch(/recovery key/);
    const json = JSON.parse((await run(w, 'slots', '--json')).out);
    expect(Object.keys(json[0]).toSorted()).toEqual(['createdAt', 'label', 'type']);
    expect(shown.err).not.toContain('unknown');
  });

  it('slots leaves the recovery key out while the server has no file for it', async () => {
    const w = await loggedIn();
    const wrap = w.store.get(RECOVERY_KEY)!;
    w.store.delete(RECOVERY_KEY);
    expect((await run(w, 'slots')).out).not.toMatch(/recovery key/i);
    w.store.set(RECOVERY_KEY, wrap);
    await w.web.save((draft) => {
      draft.slots = draft.slots.filter(({ type }) => type !== 'recovery');
    });
    expect((await run(w, 'slots')).out).toMatch(/recovery key\s+Recovery key\s+added \d{4}/);
  });

  it('slots shows ones the vault doesn’t list as unknown', async () => {
    const w = await loggedIn();
    await w.web.refresh();
    await w.web.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.type === 'recovery');
    });
    const shown = await run(w, 'slots');
    expect(shown.out).toMatch(/passkey\s+Unknown passkey\s+added \d{4}-\d{2}-\d{2}/);
    expect(shown.out).toMatch(/Mac\s+Unknown CLI\s+added/);
    expect(shown.err).toContain('may still unlock it');
    const json = JSON.parse((await run(w, 'slots', '--json')).out);
    expect(json.map((s: { type: string; unknown?: true }) => [s.type, s.unknown])).toEqual([
      ['recovery', undefined],
      ['passkey', true],
      ['cli', true],
    ]);
  });

  it('totp prints the code and seconds left; agents need --copy', async () => {
    const w = await loggedIn();
    const shown = await run(w, 'totp', 'Console');
    expect(shown.out).toMatch(/^\d{6}\n$/);
    expect(shown.err).toMatch(/Changes in \d+ s\./);
    const expected = new Set(
      [-1, 0, 1].map((step) =>
        parseTotp(SEED)?.generate({ timestamp: Date.now() + step * 30_000 }),
      ),
    );
    expect(expected.has(shown.out.trim())).toBe(true);
    noValues(shown.out + shown.err);
    expect((await run(w, 'totp', 'Stripe')).code).toBe(EXIT.notFound);
    w.ctx.agentMode = true;
    const refused = await run(w, 'totp', 'Console');
    expect(refused.code).toBe(EXIT.usage);
    expect(refused.out).toBe('');
    const copied = await run(w, 'totp', 'Console', '--copy');
    expect(copied.out).toBe('');
    expect(copied.err).toContain('Copied Console’s code.');
    expect(w.clipboard.text).toMatch(/^\d{6}$/);
  });

  it('backup writes every object, still encrypted, and needs --force to replace', async () => {
    const w = await loggedIn();
    w.ctx.agentMode = true;
    const out = join(w.paths.home, 'backup.tar');
    const wrote = await run(w, 'backup', '--out', out);
    expect(wrote.code, wrote.err).toBe(EXIT.ok);
    expect((await stat(out)).mode & 0o777).toBe(0o600);
    const tar = new TextDecoder('latin1').decode(await readFile(out));
    for (const key of w.store.keys()) expect(tar).toContain(key);
    expect(tar).not.toContain(STRIPE);
    expect((await run(w, 'backup', '--out', out)).code).toBe(EXIT.usage);
    expect((await run(w, 'backup', '--out', out, '--force')).code).toBe(EXIT.ok);
    expect((await run(w, 'backup')).code).toBe(EXIT.usage);
  });
});
