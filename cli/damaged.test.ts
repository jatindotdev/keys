import { randomBytes } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';

import { afterEach, describe, expect, it } from 'vitest';

import { newId, type VaultDoc } from '@/core/model';

import { vaultKey, vaultVersion } from '../shared/objects';
import { failureLine } from './client';
import { CliError, EXIT } from './errors';
import { main } from './main';
import { URL_BASE, world } from './test/harness';

const TOKEN = 'client-id.access\nclient-secret-value\n';

type World = Awaited<ReturnType<typeof world>>;
let current: World | undefined;

afterEach(async () => {
  await current?.cleanup();
  current = undefined;
});

async function run(w: World, ...argv: string[]) {
  w.output.out = '';
  w.output.err = '';
  const code = await main(argv, w.ctx);
  return { code, out: w.output.out, err: w.output.err };
}

/** A set-up Mac, unlocked, with one credential. */
async function loggedIn() {
  const w = await world();
  current = w;
  const { recoveryKey } = await w.web.setup('MacBook');
  await w.web.save((draft: VaultDoc) => {
    const id = newId();
    draft.credentials[id] = {
      id,
      versions: [
        {
          versionId: newId(),
          parents: [],
          createdAt: new Date().toISOString(),
          kind: 'token',
          name: 'Demo',
          tags: [],
          notes: '',
          fields: { value: 'made-up-demo-value' },
          files: {},
          env: {},
        },
      ],
    };
  });
  w.pipe(TOKEN);
  w.answer(recoveryKey);
  expect((await run(w, 'login', '--url', URL_BASE, '--label', 'CLI on test')).code).toBe(EXIT.ok);
  return w;
}

const newest = (w: World) => Math.max(...[...w.store.keys()].map((key) => vaultVersion(key) ?? 0));
const seen = async (w: World): Promise<unknown> => JSON.parse(await readFile(w.paths.seen, 'utf8'));

describe('a damaged newest copy', () => {
  it('stops every read and save, unlocked or not, and writes nothing on top', async () => {
    const w = await loggedIn();
    const damaged = newest(w) + 1;
    w.store.set(vaultKey(damaged), new Uint8Array(randomBytes(200)));
    const objects = w.store.size;
    for (const locked of [false, true]) {
      // oxlint-disable-next-line no-await-in-loop
      if (locked) await run(w, 'lock');
      for (const argv of [
        ['ls'],
        ['get', 'Demo', 'value'],
        ['rename', 'Demo', 'Other'],
        ['history', 'Demo'],
      ]) {
        // oxlint-disable-next-line no-await-in-loop
        const out = await run(w, ...argv);
        expect(out.code, argv.join(' ')).toBe(EXIT.locked);
        expect(out.out).toBe('');
        expect(out.err).toContain(`copy ${damaged} from 1970-01-01, can’t be opened`);
        expect(out.err).toContain('Open Keys in your browser');
      }
    }
    expect(w.store.size).toBe(objects);
  });

  it('works again once a good copy is on top', async () => {
    const w = await loggedIn();
    w.store.set(vaultKey(newest(w) + 1), new Uint8Array(randomBytes(200)));
    expect((await run(w, 'ls')).code).toBe(EXIT.locked);
    expect((await run(w, 'status')).err).toContain('can’t be opened');
    await w.web.refresh();
    await w.web.makeNewest();
    const out = await run(w, 'ls');
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(out.out).toContain('Demo');
  });
});

/** A Mac that saw one copy more than the server has now. */
async function wentBack() {
  const w = await loggedIn();
  const last = newest(w);
  expect(await seen(w)).toMatchObject({ url: URL_BASE, version: last });
  w.store.delete(vaultKey(last));
  return { w, last };
}

describe('a server that went back', () => {
  it('keeps what it saw in a private file, with no secrets', async () => {
    const w = await loggedIn();
    expect((await stat(w.paths.seen)).mode & 0o777).toBe(0o600);
    expect(Object.keys((await seen(w)) as object)).toEqual(['url', 'version', 'sha256']);
  });

  it.each([
    ['while unlocked', false],
    ['after a lock', true],
  ])('stops %s, until a person accepts it', async (_name, lock) => {
    const { w, last } = await wentBack();
    if (lock) await run(w, 'lock');
    for (const argv of [['ls'], ['rename', 'Demo', 'Other']]) {
      // oxlint-disable-next-line no-await-in-loop
      const out = await run(w, ...argv);
      expect(out.code).toBe(EXIT.locked);
      expect(out.err).toContain(`went back to copy ${last - 1}`);
      expect(out.err).toContain('run keys accept yourself in a terminal');
    }
    expect(newest(w)).toBe(last - 1);

    w.interactiveTerminal(true);
    w.answer('n');
    expect((await run(w, 'accept')).code).toBe(EXIT.locked);
    expect((await run(w, 'ls')).code).toBe(EXIT.locked);
    w.answer('y');
    expect((await run(w, 'accept')).code).toBe(EXIT.ok);
    const out = await run(w, 'ls');
    expect(out.code, out.err).toBe(EXIT.ok);
    expect(await seen(w)).toMatchObject({ version: last - 1 });
  });

  it('stops on other bytes under the same number', async () => {
    const w = await loggedIn();
    const last = newest(w);
    w.store.set(vaultKey(last), new Uint8Array(w.store.get(vaultKey(last - 1))!));
    const out = await run(w, 'ls');
    expect(out.code).toBe(EXIT.locked);
    expect(out.err).toContain(`changed copy ${last} after this Mac saw it`);
  });

  it('agents and scripts can’t accept it', async () => {
    const { w } = await wentBack();
    const before = await seen(w);
    expect((await run(w, 'accept')).code).toBe(EXIT.usage);
    w.interactiveTerminal(true);
    w.ctx.agentMode = true;
    const out = await run(w, 'accept');
    expect(out.code).toBe(EXIT.usage);
    expect(out.err).toContain('Agents can’t accept this.');
    expect((await run(w, 'accept', '--yes')).code).toBe(EXIT.usage);
    expect(await seen(w)).toEqual(before);
  });

  it('says there is nothing to accept when the server is fine', async () => {
    const w = await loggedIn();
    w.interactiveTerminal(true);
    const out = await run(w, 'accept');
    expect(out.code).toBe(EXIT.ok);
    expect(out.err).toContain('Nothing to accept.');
  });

  it('doesn’t warn for another server URL, or without a readable file', async () => {
    const { w } = await wentBack();
    await run(w, 'lock');
    await writeFile(
      w.paths.seen,
      JSON.stringify({ url: 'https://other.test', version: 99, sha256: 'x' }),
    );
    expect((await run(w, 'ls')).code).toBe(EXIT.ok);
    await run(w, 'lock');
    await writeFile(w.paths.seen, 'not json');
    expect((await run(w, 'ls')).code).toBe(EXIT.ok);
  });

  it('logout removes what was seen', async () => {
    const w = await loggedIn();
    await run(w, 'logout', '--yes');
    await expect(stat(w.paths.seen)).rejects.toThrow('ENOENT');
  });
});

it('the starting agent passes its exit code on', () => {
  expect(failureLine(new CliError('Stop here.', EXIT.locked))).toBe('error 4 Stop here.');
});
