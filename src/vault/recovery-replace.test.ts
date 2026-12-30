import { describe, expect, it } from 'vitest';

import type { VaultDoc } from '@/core/model';

import { RECOVERY_KEY, vaultKey, WAITING_RECOVERY_PREFIX } from '../../shared/objects';
import { ageOps } from './age-ops';
import { PasskeyCancelledError, WrongPasskeyError } from './passkeys';
import {
  LockedError,
  NoPasskeyError,
  NotNewRecoveryKeyError,
  ReadOnlyError,
  Session,
  WrongRecoveryKeyError,
} from './session';
import { ApiRequestError, OfflineError, PasskeyHints } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

const NEW_WORKS = { works: 'new' };
const BOTH_WORK = { works: 'old', newKey: 'waiting' };
const NOT_STORED = { works: 'old', newKey: 'not-stored' };
const UNDONE = { works: 'old', newKey: 'removed' };
const ANOTHER_WORKS = { works: 'another', isNewKeyWaiting: false };
const WRONG_KEY = 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA';
let dbCount = 0;

function device(storage: MemoryStorage, passkeys = new FakePasskeys()) {
  const host = new FakeHost();
  const session = new Session({
    storage,
    hints: new PasskeyHints(`recovery-test-${dbCount++}`),
    crypto: ageOps,
    passkeys,
    rpId: 'localhost',
    host,
    recoveryLogN: TEST_SCRYPT_LOG_N,
    swapSettleMs: 1,
  });
  return { session, host, passkeys };
}

async function setUp() {
  const storage = new MemoryStorage();
  // Times like the real server's, in step with the fake host's clock.
  let writes = 0;
  storage.now = () => Date.parse('2026-12-04T10:00:00.000Z') + ++writes;
  const first = device(storage);
  await first.session.start();
  const { recoveryKey: oldKey } = await first.session.setup('MacBook');
  return { storage, oldKey, ...first };
}

/** Which keys open the vault on a device that never saw it, and that one of them does. */
async function opens(storage: MemoryStorage, keys: string[]): Promise<boolean[]> {
  const results: boolean[] = [];
  for (const key of keys) {
    const { session } = device(storage);
    results.push(
      await session.unlockWithRecovery(key).then(
        () => session.getSnapshot().status.kind === 'unlocked',
        (error: unknown) => {
          if (error instanceof WrongRecoveryKeyError) return false;
          throw error;
        },
      ),
    );
    session.lock();
  }
  return results;
}

function waiting(storage: MemoryStorage): string[] {
  return [...storage.objects.keys()].filter((key) => key.startsWith(WAITING_RECOVERY_PREFIX));
}

const recoveryOf = (session: Session) => session.getSnapshot().recovery;
/** What a page opened now would pass on. */
const sinceOf = (session: Session) => recoveryOf(session)?.unfinishedSince;

/** A new key stored and typed, with the swap never reaching the server. */
async function halfDone() {
  const world = await setUp();
  const { session, storage } = world;
  const { recoveryKey: newKey } = await session.startRecoveryReplacement();
  storage.beforeSwap = () => Promise.reject(new OfflineError());
  expect(await session.finishRecoveryReplacement(newKey)).toEqual(BOTH_WORK);
  storage.beforeSwap = undefined;
  return { ...world, newKey };
}

describe('replacing the recovery key', () => {
  it('swaps the old key for the new one, which opens it as the age tool would', async () => {
    const { session, storage, oldKey, passkeys, host } = await setUp();
    const prompts = passkeys.prompts;
    host.time += 60_000;
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    expect(passkeys.prompts).toBe(prompts + 1);
    expect(newKey).not.toBe(oldKey);
    await session.finishRecoveryReplacement(newKey.toLowerCase().replaceAll('-', ' '));

    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
    expect(waiting(storage)).toEqual([]);
    const identity = await ageOps.unwrapWithPassphrase(
      newKey,
      storage.objects.get(RECOVERY_KEY)!.bytes,
    );
    const plain = await ageOps.decrypt(identity, storage.objects.get(vaultKey(2))!.bytes);
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const doc = JSON.parse(new TextDecoder().decode(plain)) as VaultDoc;
    const madeAt = new Date(host.time).toISOString();
    expect(doc.slots.find((s) => s.type === 'recovery')?.createdAt).toBe(madeAt);
    expect(recoveryOf(session)).toEqual({ madeAt });
  });

  it('stores nothing before the whole key is typed back', async () => {
    const { session, storage, oldKey } = await setUp();
    const before = [...storage.objects.keys()];
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    const almost = newKey.slice(0, -1) + (newKey.endsWith('A') ? 'B' : 'A');
    for (const typed of ['', newKey.slice(0, -1), almost, oldKey, WRONG_KEY]) {
      await expect(session.finishRecoveryReplacement(typed)).rejects.toThrow(
        NotNewRecoveryKeyError,
      );
    }
    expect([...storage.objects.keys()]).toEqual(before);
    session.cancelRecoveryReplacement();
    await expect(session.finishRecoveryReplacement(newKey)).rejects.toThrow(LockedError);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
  });

  it('never says a key in an error', async () => {
    const { session, storage } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.beforeSwap = () => Promise.reject(new OfflineError());
    for (const typed of [WRONG_KEY, newKey]) {
      const said = await session.finishRecoveryReplacement(typed).then(
        (outcome) => JSON.stringify(outcome),
        (error: unknown) => (error instanceof Error ? `${error.stack} ${String(error.cause)}` : ''),
      );
      expect(said).not.toBe('');
      expect(said.includes(typed)).toBe(false);
    }
  });

  it('needs a passkey of this vault', async () => {
    const { session, storage, passkeys } = await setUp();
    passkeys.hang = true;
    const waitingForPasskey = session.startRecoveryReplacement();
    await new Promise((resolve) => {
      setTimeout(resolve);
    });
    session.cancelPasskey();
    await expect(waitingForPasskey).rejects.toThrow(PasskeyCancelledError);
    passkeys.hang = false;
    passkeys.choose = await new FakePasskeys().create('Other', new AbortController().signal);
    await expect(session.startRecoveryReplacement()).rejects.toThrow(WrongPasskeyError);
    expect(waiting(storage)).toEqual([]);
  });

  it('says to add a passkey when the vault has none', async () => {
    const { storage, oldKey, passkeys } = await setUp();
    storage.objects.delete(`keys/${passkeys.created[0]!.slotId}.age`);
    const other = device(storage);
    await other.session.unlockWithRecovery(oldKey);
    await expect(other.session.startRecoveryReplacement()).rejects.toThrow(NoPasskeyError);
  });

  it('refuses while the vault is read only, and when it turns read only before the end', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.tamper(vaultKey(2), new Uint8Array([1, 2, 3]));
    await session.refresh();
    expect(session.getSnapshot().readOnly?.reason).toBe('damaged');
    await expect(session.finishRecoveryReplacement(newKey)).rejects.toThrow(ReadOnlyError);
    await expect(session.startRecoveryReplacement()).rejects.toThrow(ReadOnlyError);
    expect(await opens(storage, [newKey])).toEqual([false]);
    const kept = await ageOps.unwrapWithPassphrase(
      oldKey,
      storage.objects.get(RECOVERY_KEY)!.bytes,
    );
    expect(kept).toMatch(/^AGE-SECRET-KEY-1/);
  });
});

describe('a replacement that stops part way', () => {
  it('leaves the old key when the new wrap never arrives, and goes on after', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.beforePut = () => Promise.reject(new OfflineError());
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(NOT_STORED);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
    await session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
  });

  it('goes on when the new wrap arrived and its answer didn’t', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    const put = storage.put.bind(storage);
    storage.put = async (key, bytes) => {
      await put(key, bytes);
      storage.put = put;
      throw new OfflineError();
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(BOTH_WORK);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, true]);
    await session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
    expect(waiting(storage)).toEqual([]);
  });

  it('never swaps a wrap the server kept wrong', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    const get = storage.get.bind(storage);
    storage.get = async (key) => {
      if (key.startsWith(WAITING_RECOVERY_PREFIX)) storage.tamper(key, new Uint8Array([1]));
      return get(key);
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(NOT_STORED);
    storage.get = get;
    expect(waiting(storage)).toEqual([]);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
  });

  it('keeps both keys working before the swap, and says so', async () => {
    const { session, storage, oldKey, newKey } = await halfDone();
    expect(waiting(storage)).toHaveLength(1);
    expect(recoveryOf(session)?.unfinishedSince).toBeDefined();
    expect(await opens(storage, [oldKey, newKey, WRONG_KEY])).toEqual([true, true, false]);
    await session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
    expect(recoveryOf(session)?.unfinishedSince).toBeUndefined();
  });

  it('counts as done when only the swap’s answer is lost', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.afterSwap = () => {
      throw new OfflineError();
    };
    await session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
  });

  it('finds out on the next try when the network went with the answer', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.afterSwap = () => {
      storage.offline = true;
      throw new OfflineError();
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual({ works: 'unknown' });
    storage.offline = false;
    await session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
    expect(recoveryOf(session)?.unfinishedSince).toBeUndefined();
  });

  it('is done although the new date couldn’t be saved', async () => {
    const { session, storage, oldKey, host } = await setUp();
    host.time += 60_000;
    storage.now = () => host.time;
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.afterSwap = () => {
      storage.beforePut = () => Promise.reject(new OfflineError());
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(NEW_WORKS);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
    const madeAt = new Date(host.time).toISOString();
    await session.refresh();
    expect(recoveryOf(session)).toEqual({ madeAt });
  });

  it('stops before the swap when Keys locks meanwhile', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.beforePut = () => {
      session.lock();
      return Promise.resolve();
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(BOTH_WORK);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, true]);
  });

  it('is finished on another device by typing the new key', async () => {
    const { storage, oldKey, newKey, passkeys } = await halfDone();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    expect(recoveryOf(other.session)?.unfinishedSince).toBeDefined();
    await expect(other.session.startRecoveryReplacement()).rejects.toThrow('already waiting');
    await other.session.resumeRecoveryReplacement(sinceOf(other.session));
    for (const typed of [oldKey, WRONG_KEY]) {
      await expect(other.session.finishRecoveryReplacement(typed)).rejects.toThrow(
        NotNewRecoveryKeyError,
      );
    }
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, true]);
    await other.session.finishRecoveryReplacement(newKey);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
  });

  it.each(['resumeRecoveryReplacement', 'undoRecoveryReplacement'] as const)(
    '%s tells the truth when its page was open while the replacement ended',
    async (go) => {
      const ends = {
        finished: async ({ session, newKey }: Awaited<ReturnType<typeof halfDone>>) => {
          await session.finishRecoveryReplacement(newKey);
        },
        undone: async ({ session }: Awaited<ReturnType<typeof halfDone>>) => {
          await session.undoRecoveryReplacement(sinceOf(session));
        },
        'finished, then another one started': async (
          world: Awaited<ReturnType<typeof halfDone>>,
        ) => {
          const { session, storage, newKey } = world;
          await session.finishRecoveryReplacement(newKey);
          const { recoveryKey } = await session.startRecoveryReplacement();
          storage.beforeSwap = () => Promise.reject(new OfflineError());
          await session.finishRecoveryReplacement(recoveryKey);
        },
      };
      const works: Record<string, string> = {};
      for (const [name, end] of Object.entries(ends)) {
        // oxlint-disable no-await-in-loop -- one world at a time
        const world = await halfDone();
        const other = device(world.storage, world.passkeys);
        await other.session.unlockWithPasskey();
        const since = sinceOf(other.session);
        expect(since).toBeDefined();
        await end(world);
        // The window got the focus back.
        await other.session.refresh();
        works[name] = (await other.session[go](since))?.works ?? 'goes on';
        expect(await opens(world.storage, [world.oldKey, world.newKey])).toEqual(
          name === 'undone' ? [true, false] : [false, true],
        );
        // One started since is none of this page's business.
        expect(waiting(world.storage)).toHaveLength(name.endsWith('started') ? 1 : 0);
        // oxlint-enable no-await-in-loop
      }
      expect(works).toEqual({
        finished: 'new',
        undone: 'old',
        'finished, then another one started': 'new',
      });
    },
  );

  it('is no error when another device just finished it with the same key', async () => {
    const { session, storage, oldKey, newKey, passkeys } = await halfDone();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    await other.session.resumeRecoveryReplacement(sinceOf(other.session));
    await session.finishRecoveryReplacement(newKey);
    await expect(other.session.finishRecoveryReplacement(oldKey)).rejects.toThrow(
      NotNewRecoveryKeyError,
    );
    expect(await other.session.finishRecoveryReplacement(newKey)).toEqual(NEW_WORKS);
    expect(await opens(storage, [oldKey, newKey])).toEqual([false, true]);
  });

  it('is undone on another device, and the old key stays', async () => {
    const { storage, oldKey, newKey, passkeys } = await halfDone();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const third = device(storage, passkeys);
    await third.session.unlockWithPasskey();
    expect(await other.session.undoRecoveryReplacement(sinceOf(other.session))).toEqual(UNDONE);
    expect(recoveryOf(other.session)?.unfinishedSince).toBeUndefined();
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
    // Its Settings still showed Finish.
    expect(await third.session.resumeRecoveryReplacement(sinceOf(third.session))).toEqual(UNDONE);
    expect(recoveryOf(third.session)?.unfinishedSince).toBeUndefined();
  });

  it('is undone by a device once it has heard of it', async () => {
    const { session, storage, oldKey, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.beforeSwap = () => Promise.reject(new OfflineError());
    expect(await session.finishRecoveryReplacement(newKey)).toEqual(BOTH_WORK);
    await expect(other.session.undoRecoveryReplacement(sinceOf(other.session))).rejects.toThrow(
      'already finished or undone',
    );
    await other.session.refresh();
    expect(await other.session.undoRecoveryReplacement(sinceOf(other.session))).toEqual(UNDONE);
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
  });

  it('isn’t shown when only removing the waiting copy failed', async () => {
    const { session, storage, newKey } = await halfDone();
    const [key] = waiting(storage);
    const { bytes } = storage.objects.get(key!)!;
    await session.finishRecoveryReplacement(newKey);
    storage.tamper(key!, bytes);
    await session.refresh();
    expect(recoveryOf(session)?.unfinishedSince).toBeUndefined();
    // The next replacement removes it, or this key would go on working.
    const { recoveryKey: thirdKey } = await session.startRecoveryReplacement();
    await session.finishRecoveryReplacement(thirdKey);
    expect(waiting(storage)).toEqual([]);
    expect(await opens(storage, [newKey, thirdKey])).toEqual([false, true]);
  });
});

describe('two devices', () => {
  it('replacing at once: one wins, the other says so and leaves nothing behind', async () => {
    const { session, storage, oldKey, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const { recoveryKey: mine } = await session.startRecoveryReplacement();
    const { recoveryKey: theirs } = await other.session.startRecoveryReplacement();
    storage.beforeSwap = async () => {
      storage.beforeSwap = undefined;
      await other.session.finishRecoveryReplacement(theirs);
    };
    expect(await session.finishRecoveryReplacement(mine)).toEqual(ANOTHER_WORKS);
    expect(await opens(storage, [oldKey, mine, theirs])).toEqual([false, false, true]);
    expect(waiting(storage)).toEqual([]);
  });

  it('refuses a new key whose replacement started before another finished', async () => {
    const { session, storage, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const { recoveryKey: mine } = await session.startRecoveryReplacement();
    const { recoveryKey: theirs } = await other.session.startRecoveryReplacement();
    await other.session.finishRecoveryReplacement(theirs);
    expect(await session.finishRecoveryReplacement(mine)).toEqual(ANOTHER_WORKS);
    expect(await opens(storage, [mine, theirs])).toEqual([false, true]);
  });

  it('keeps a save made on another device meanwhile', async () => {
    const { session, storage, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.beforeSwap = async () => {
      storage.beforeSwap = undefined;
      await other.session.save((draft) => {
        draft.settings.expiryWarningDays = 7;
      });
    };
    await session.finishRecoveryReplacement(newKey);
    const { vault } = session.getSnapshot();
    expect(vault?.settings.expiryWarningDays).toBe(7);
    expect(storage.objects.has(vaultKey(3))).toBe(true);
  });

  it('a lock screen open since before takes only the new key', async () => {
    const { session, storage, oldKey } = await setUp();
    const stale = [device(storage), device(storage)];
    await Promise.all(stale.map((d) => d.session.start()));
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    await session.finishRecoveryReplacement(newKey);
    await expect(stale[0]!.session.unlockWithRecovery(oldKey)).rejects.toThrow(
      WrongRecoveryKeyError,
    );
    await stale[1]!.session.unlockWithRecovery(newKey);
    expect(stale[1]!.session.getSnapshot().status.kind).toBe('unlocked');
  });
});

describe('leaving part way', () => {
  it('a lock with the new key on screen says afterwards that nothing was replaced', async () => {
    const { session, storage, oldKey } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    session.lock();
    await session.unlockWithPasskey();
    expect(await session.checkRecovery()).toEqual(NOT_STORED);
    expect(await session.checkRecovery()).toBeUndefined();
    expect(await opens(storage, [oldKey, newKey])).toEqual([true, false]);
  });

  it('a lock once it’s over, or after leaving, has nothing to say', async () => {
    const { session } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    await session.finishRecoveryReplacement(newKey);
    await session.startRecoveryReplacement();
    session.cancelRecoveryReplacement();
    session.lock();
    await session.unlockWithPasskey();
    expect(await session.checkRecovery()).toBeUndefined();
  });

  it('leaving while the passkey is being confirmed starts nothing', async () => {
    const { session, storage } = await setUp();
    const list = storage.list.bind(storage);
    storage.list = (prefix) => {
      session.cancelRecoveryReplacement();
      return list(prefix);
    };
    await expect(session.startRecoveryReplacement()).rejects.toThrow(PasskeyCancelledError);
    storage.list = list;
    session.lock();
    await session.unlockWithPasskey();
    expect(await session.checkRecovery()).toBeUndefined();
  });

  it('leaving when Keys couldn’t check keeps Settings from saying which key works', async () => {
    const { session, storage } = await setUp();
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    storage.afterSwap = () => {
      storage.offline = true;
    };
    expect(await session.finishRecoveryReplacement(newKey)).toEqual({ works: 'unknown' });
    session.cancelRecoveryReplacement();
    expect(await session.checkRecovery()).toEqual({ works: 'unknown' });
    expect(recoveryOf(session)?.isUnchecked).toBe(true);
    storage.offline = false;
    // A refresh reads the files, but only a check compares them with the keys the person holds.
    await session.refresh();
    expect(recoveryOf(session)?.isUnchecked).toBe(true);
    expect(await session.checkRecovery()).toEqual(NEW_WORKS);
    expect(recoveryOf(session)?.isUnchecked).toBeUndefined();
  });
});

describe('a waiting file removed between the listing and the fetch', () => {
  it('is left out, on load and at the lock screen', async () => {
    const { storage, oldKey } = await halfDone();
    const get = storage.get.bind(storage);
    storage.get = (key) => {
      if (key.startsWith(WAITING_RECOVERY_PREFIX)) storage.objects.delete(key);
      return get(key);
    };
    const { session } = device(storage);
    await session.start();
    expect(session.getSnapshot().status.kind).toBe('locked');
    await session.unlockWithRecovery(oldKey);
    expect(recoveryOf(session)?.unfinishedSince).toBeUndefined();
  });

  it('any other missing file still is an error', async () => {
    const { storage } = await setUp();
    const get = storage.get.bind(storage);
    storage.get = (key) =>
      key === RECOVERY_KEY ? Promise.reject(new ApiRequestError(404, 'not-found')) : get(key);
    const { session } = device(storage);
    await session.start();
    expect(session.getSnapshot().status.kind).toBe('unavailable');
  });
});

describe('copies and backups', () => {
  it('an older copy made the newest keeps the date of the key in place', async () => {
    const { session, storage, host } = await setUp();
    host.time += 24 * 60 * 60_000;
    storage.now = () => host.time;
    const { recoveryKey: newKey } = await session.startRecoveryReplacement();
    await session.finishRecoveryReplacement(newKey);
    const madeAt = new Date(host.time).toISOString();
    // Copy 2, with the new date, is damaged. Copy 1 has the first key's date.
    storage.tamper(vaultKey(2), new Uint8Array([1, 2, 3]));
    const other = device(storage);
    await other.session.unlockWithRecovery(newKey).catch(() => undefined);
    await other.session.openAnyway();
    expect(recoveryOf(other.session)?.madeAt).toBe(madeAt);
    await other.session.makeNewest();
    const { vault } = other.session.getSnapshot();
    expect(vault?.slots.find((s) => s.type === 'recovery')?.createdAt).toBe(madeAt);
    expect(await opens(storage, [newKey])).toEqual([true]);
  });

  it('a backup of a half-done replacement opens with both keys once restored', async () => {
    const { session, storage, oldKey, newKey } = await halfDone();
    const tar = new Uint8Array(await (await session.exportBackup()).arrayBuffer());
    const restored = new MemoryStorage();
    for (const [name, bytes] of readTar(tar)) restored.tamper(name, bytes);
    expect([...restored.objects.keys()].toSorted()).toEqual([...storage.objects.keys()].toSorted());
    expect(await opens(restored, [oldKey, newKey])).toEqual([true, true]);
  });
});

it('a refused swap keeps both keys', async () => {
  const { session, storage, oldKey } = await setUp();
  const { recoveryKey: newKey } = await session.startRecoveryReplacement();
  storage.beforeSwap = () => Promise.reject(new ApiRequestError(500, undefined));
  expect(await session.finishRecoveryReplacement(newKey)).toEqual(BOTH_WORK);
  expect(await opens(storage, [oldKey, newKey])).toEqual([true, true]);
});

const TAR_BLOCK = 512;
const TAR_NAME = 100;
const TAR_SIZE_AT = 124;
const TAR_SIZE_LENGTH = 11;

function readTar(tar: Uint8Array<ArrayBuffer>): [string, Uint8Array<ArrayBuffer>][] {
  const files: [string, Uint8Array<ArrayBuffer>][] = [];
  const read = (from: number, length: number) =>
    new TextDecoder().decode(tar.slice(from, from + length)).replace(/\0.*$/s, '');
  for (let at = 0; at < tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(read(at + TAR_SIZE_AT, TAR_SIZE_LENGTH), 8);
    const start = at + TAR_BLOCK;
    files.push([read(at, TAR_NAME), tar.slice(start, start + size)]);
    at = start + Math.ceil(size / TAR_BLOCK) * TAR_BLOCK;
  }
  return files;
}
