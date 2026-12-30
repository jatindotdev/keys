import { describe, expect, it, vi } from 'vitest';

import { newId } from '@/core/model';

import { RECOVERY_KEY, slotKey, vaultKey, waitingRecoveryKey } from '../../shared/objects';
import { ageOps } from './age-ops';
import { PasskeyCancelledError, type PasskeyRef } from './passkeys';
import {
  NoRecoveryKeyError,
  NotNewRecoveryKeyError,
  Session,
  WrongRecoveryKeyError,
} from './session';
import { ApiRequestError, OfflineError, PasskeyHints } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

const NONE = { kind: 'none' };
let dbCount = 0;

function device(storage: MemoryStorage, passkeys = new FakePasskeys()) {
  const session = new Session({
    storage,
    hints: new PasskeyHints(`recovery-create-test-${dbCount++}`),
    crypto: ageOps,
    passkeys,
    rpId: 'localhost',
    host: new FakeHost(),
    recoveryLogN: TEST_SCRYPT_LOG_N,
    swapSettleMs: 1,
    setupRetryMs: 1,
  });
  return { session, passkeys };
}

/** A vault whose setup couldn't store the recovery key's file. */
async function withoutRecovery() {
  const storage = new MemoryStorage();
  const put = storage.put.bind(storage);
  storage.put = (key, bytes) =>
    key === RECOVERY_KEY ? Promise.reject(new OfflineError()) : put(key, bytes);
  const first = device(storage);
  await first.session.start();
  await expect(first.session.setup('MacBook')).rejects.toThrow(NoRecoveryKeyError);
  storage.put = put;
  return { storage, ...first };
}

const recordOf = (session: Session) =>
  session.getSnapshot().vault?.slots.find(({ type }) => type === 'recovery');

describe('a vault without a recovery key', () => {
  it('is open after setup, says there is none, and keeps no record of one', async () => {
    const { session, passkeys, storage } = await withoutRecovery();
    expect(session.getSnapshot().status.kind).toBe('unlocked');
    expect(session.getSnapshot().noRecovery).toEqual(NONE);
    expect(recordOf(session)).toBeUndefined();
    const other = device(storage, passkeys);
    await other.session.start();
    expect(other.session.getSnapshot().status).toMatchObject({ hasRecovery: false });
    await other.session.unlockWithPasskey();
    expect(other.session.getSnapshot().noRecovery).toEqual(NONE);
    expect(recordOf(other.session)).toBeUndefined();
    session.lock();
    expect(session.getSnapshot().noRecovery).toBeUndefined();
  });

  it('gets one that opens it, as the age tool would, and records it', async () => {
    const { session, storage, passkeys } = await withoutRecovery();
    const { prompts } = passkeys;
    const { recoveryKey } = await session.startFirstRecovery();
    expect(passkeys.prompts).toBe(prompts + 1);
    expect(storage.objects.has(RECOVERY_KEY)).toBe(false);
    const wrong = 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA';
    await expect(session.finishRecoveryReplacement(wrong)).rejects.toThrow(NotNewRecoveryKeyError);
    expect(storage.objects.has(RECOVERY_KEY)).toBe(false);
    expect(await session.finishRecoveryReplacement(recoveryKey)).toEqual({
      isFirst: true,
      works: 'new',
    });
    const { recovery, noRecovery } = session.getSnapshot();
    expect(noRecovery).toBeUndefined();
    expect(recovery).toEqual({ madeAt: recordOf(session)?.createdAt });
    const other = device(storage);
    await other.session.unlockWithRecovery(recoveryKey);
    expect(other.session.getSnapshot().status.kind).toBe('unlocked');
  });

  it('refuses when another device made one meanwhile', async () => {
    const { session, storage, passkeys } = await withoutRecovery();
    const other = device(storage, passkeys);
    await other.session.unlockWithPasskey();
    const { recoveryKey } = await other.session.startFirstRecovery();
    await other.session.finishRecoveryReplacement(recoveryKey);
    await expect(session.startFirstRecovery()).rejects.toThrow('There is a recovery key now.');
    expect(session.getSnapshot().noRecovery).toBeUndefined();
  });

  it('starts nothing without the passkey', async () => {
    const { session, storage, passkeys } = await withoutRecovery();
    passkeys.hang = true;
    const starting = session.startFirstRecovery();
    await new Promise((resolve) => {
      setTimeout(resolve);
    });
    session.cancelPasskey();
    await expect(starting).rejects.toThrow(PasskeyCancelledError);
    expect(storage.objects.has(RECOVERY_KEY)).toBe(false);
  });

  it('never puts a wrap in place that doesn’t open', async () => {
    const { session, storage } = await withoutRecovery();
    const { recoveryKey } = await session.startFirstRecovery();
    const junk = await ageOps.wrapWithPassphrase(recoveryKey, 'junk', TEST_SCRYPT_LOG_N);
    const wrapping = vi.spyOn(ageOps, 'wrapWithPassphrase').mockResolvedValue(junk);
    const outcome = await session.finishRecoveryReplacement(recoveryKey);
    wrapping.mockRestore();
    expect(outcome).toEqual({ isFirst: true, works: 'none' });
    expect(storage.objects.has(RECOVERY_KEY)).toBe(false);
    expect(await session.finishRecoveryReplacement(recoveryKey)).toMatchObject({ works: 'new' });
  });

  it('with a key left waiting, says so, and the new one ends it', async () => {
    const { session, storage, passkeys } = await withoutRecovery();
    const [{ slotId, credentialId }] = passkeys.created as [PasskeyRef];
    const secret = await ageOps.unwrapWithPassphrase(
      credentialId,
      storage.objects.get(slotKey(slotId))!.bytes,
    );
    const waitingKey = waitingRecoveryKey(newId());
    const waitingFor = 'BBBB-BBBB-BBBB-BBBB-BBBB-BBBB-BBBB';
    storage.tamper(
      waitingKey,
      await ageOps.wrapWithPassphrase(waitingFor, secret, TEST_SCRYPT_LOG_N),
    );
    await session.refresh();
    const { uploaded } = storage.objects.get(waitingKey)!;
    expect(session.getSnapshot().noRecovery).toEqual({ kind: 'none', waitingSince: uploaded });
    await device(storage).session.unlockWithRecovery(waitingFor);
    const { recoveryKey } = await session.startFirstRecovery();
    expect(await session.finishRecoveryReplacement(recoveryKey)).toMatchObject({ works: 'new' });
    expect(storage.objects.has(waitingKey)).toBe(false);
    await expect(device(storage).session.unlockWithRecovery(waitingFor)).rejects.toThrow(
      WrongRecoveryKeyError,
    );
  });
});

async function opened() {
  const storage = new MemoryStorage();
  const first = device(storage);
  await first.session.start();
  await first.session.setup('MacBook');
  return { storage, ...first };
}

describe('what doesn’t count as missing', () => {
  it('a listing that leaves the file out while it can be read', async () => {
    const { session, storage } = await opened();
    const list = storage.list.bind(storage);
    storage.list = async (prefix) => (await list(prefix)).filter(({ key }) => key !== RECOVERY_KEY);
    await session.refresh();
    expect(session.getSnapshot().noRecovery).toEqual({ kind: 'unchecked', isShown: false });
    await expect(session.startFirstRecovery()).rejects.toThrow('Keys couldn’t check.');
    storage.list = list;
    await session.refresh();
    expect(session.getSnapshot().noRecovery).toBeUndefined();
  });

  const failures: [string, Error][] = [
    ['offline', new OfflineError()],
    ['a refused sign-in', new ApiRequestError(401, 'unauthorized')],
    ['a server error', new ApiRequestError(500, undefined)],
    ['a 404 that isn’t the Worker’s', new ApiRequestError(404, undefined)],
  ];
  it.each(failures)('%s, when the file is asked for', async (_name, error) => {
    const { session, storage } = await opened();
    storage.objects.delete(RECOVERY_KEY);
    const get = storage.get.bind(storage);
    storage.get = (key) => (key === RECOVERY_KEY ? Promise.reject(error) : get(key));
    await session.refresh();
    expect(session.getSnapshot().noRecovery).toEqual({ kind: 'unchecked', isShown: false });
    storage.get = get;
    await session.refresh();
    expect(session.getSnapshot().noRecovery).toEqual(NONE);
  });

  it('a listing that fails', async () => {
    const { session, storage } = await opened();
    storage.objects.delete(RECOVERY_KEY);
    storage.offline = true;
    await session.refresh();
    expect(session.getSnapshot().noRecovery).toBeUndefined();
    expect(session.getSnapshot().recovery).toBeDefined();
    await expect(session.startFirstRecovery()).rejects.toThrow('Can’t reach Keys.');
  });
});

it('the false record goes with the first refresh after setup ended offline', async () => {
  const storage = new MemoryStorage();
  const put = storage.put.bind(storage);
  storage.put = async (key, bytes) => {
    if (key === RECOVERY_KEY) storage.offline = true;
    return put(key, bytes);
  };
  const { session } = device(storage);
  await session.start();
  await expect(session.setup('MacBook')).rejects.toThrow(NoRecoveryKeyError);
  expect(session.getSnapshot().noRecovery).toEqual({ kind: 'unchecked', isShown: false });
  expect(recordOf(session)).toBeDefined();
  storage.offline = false;
  await session.refresh();
  expect(session.getSnapshot().noRecovery).toEqual(NONE);
  expect(recordOf(session)).toBeUndefined();
  expect(storage.objects.has(vaultKey(2))).toBe(true);
  await session.refresh();
  expect(storage.objects.has(vaultKey(3))).toBe(false);
});
