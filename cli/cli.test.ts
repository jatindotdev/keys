import { stat } from 'node:fs/promises';

import { afterEach, describe, expect, it } from 'vitest';

import { currentVersion } from '@/core/merge';
import type { VaultDoc } from '@/core/model';
import { newId } from '@/core/model';
import { LastPasskeyError } from '@/vault/session';
import { isCliSlotFile } from '@/vault/slots';

import { slotKey } from '../shared/objects';
import { EXIT } from './errors';
import { main } from './main';
import { URL_BASE, world } from './test/harness';

const TOKEN = 'client-id.access\nclient-secret-value\n';
const STRIPE = 'sk_test_51NcCLIexample000000000000';

type World = Awaited<ReturnType<typeof world>>;
let current: World | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

/** A web device makes the vault with a passkey and two credentials, then the CLI logs in. */
async function loggedIn(idleMs?: number): Promise<World & { recoveryKey: string }> {
  const w = await world({ idleMs });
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
    expect((await run(w, 'status')).err).toContain('Unlocked.');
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

  it('says to set up on the web first when there is no vault', async () => {
    const w = await world();
    current = w;
    w.pipe(TOKEN);
    expect((await run(w, 'login', '--url', URL_BASE)).code).toBe(EXIT.setup);
  });
});

describe('reading', () => {
  it('gets the main value, a field by label, and fails clearly on unknown names', async () => {
    const w = await loggedIn();
    expect((await run(w, 'get', 'stripe')).out).toBe(`${STRIPE}\n`);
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

  it('copies a value and clears it after the vault’s clipboard time', async () => {
    const w = await loggedIn();
    await w.web.save((draft) => {
      draft.settings.clipboardClearSeconds = 0;
    });
    const copied = await run(w, 'get', 'Stripe', '--copy');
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
    expect((await run(w, 'get', 'Mail')).out).toBe('hunter2\n');
  });

  it('refuses an empty value and a field the kind lacks', async () => {
    const w = await loggedIn();
    w.pipe('');
    expect((await run(w, 'set', 'Stripe', 'value')).code).toBe(EXIT.usage);
    w.pipe('x');
    expect((await run(w, 'set', 'Stripe', 'colour')).code).toBe(EXIT.usage);
  });
});

describe('the session agent', () => {
  it('locks on keys lock, then unlocks again with one prompt', async () => {
    const w = await loggedIn();
    expect((await run(w, 'lock')).err).toContain('Locked.');
    expect((await run(w, 'status')).err).toContain('Locked.');
    expect((await run(w, 'get', 'Stripe')).out).toBe(`${STRIPE}\n`);
    expect(w.enclave.prompts).toBe(2);
    await run(w, 'get', 'Database');
    expect(w.enclave.prompts).toBe(2);
  });

  it('stops by itself once idle', async () => {
    const w = await loggedIn(10);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await run(w, 'status')).err).toContain('Locked.');
  });

  it('exits 4 when the prompt is cancelled', async () => {
    const w = await loggedIn();
    await run(w, 'lock');
    w.enclave.cancel = true;
    const result = await run(w, 'get', 'Stripe');
    expect(result.code).toBe(EXIT.locked);
    expect(result.err).toContain('cancelled');
  });
});

describe('removing the CLI', () => {
  it('logout removes local files; the web removes the slot without counting it as a passkey', async () => {
    const w = await loggedIn();
    const out = await run(w, 'logout');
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

  it('the locked web counts passkeys only', async () => {
    const w = await loggedIn();
    w.web.lock();
    const status = w.web.getSnapshot().status;
    expect(status).toEqual({ kind: 'locked', passkeys: 1, hasRecovery: true });
  });
});
