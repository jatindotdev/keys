import { afterEach, describe, expect, it, vi } from 'vitest';

import { appendVersion } from '@/core/merge';
import { VAULT_FORMAT, type VaultDoc } from '@/core/model';

import { RECOVERY_KEY, slotKey, VAULT_PREFIX, vaultKey } from '../../shared/objects';
import { ageOps, DamagedFileError } from './age-ops';
import { CryptoStoppedError, type VaultCrypto, WorkerCrypto } from './crypto';
import { PasskeyCancelledError } from './passkeys';
import {
  DamagedVaultError,
  MAX_LOOK_BACK,
  NewestChangedError,
  OpenFailedError,
  QUESTION_TIMEOUT_MS,
  ReadOnlyError,
  Session,
  SlotListedError,
  UNKNOWN_SLOT_AGE_MS,
  UntriedCopiesError,
  VaultFormatError,
  WentBackError,
  WrongRecoveryKeyError,
} from './session';
import { ApiRequestError, OfflineError, SeenCopies } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

let dbCount = 0;

function device(storage: MemoryStorage, options: { seen?: SeenCopies; crypto?: VaultCrypto } = {}) {
  const host = new FakeHost();
  const passkeys = new FakePasskeys();
  const seen = options.seen ?? new SeenCopies(`damaged-test-${dbCount++}`);
  const session = new Session({
    storage,
    seen,
    crypto: options.crypto ?? ageOps,
    passkeys,
    rpId: 'localhost',
    host,
    recoveryLogN: TEST_SCRYPT_LOG_N,
  });
  return { session, host, seen, passkeys };
}

function add(name: string) {
  return (draft: VaultDoc) => {
    const id = name.toLowerCase();
    draft.credentials[id] = { id, versions: [] };
    appendVersion(draft.credentials[id], {
      kind: 'generic',
      name,
      tags: [],
      notes: '',
      fields: {},
      files: {},
      env: {},
    });
  };
}

const names = (session: Session) => Object.keys(session.getSnapshot().vault?.credentials ?? {});
const question = (session: Session) => {
  const { status } = session.getSnapshot();
  return status.kind === 'locked' ? status.question : undefined;
};

/** A vault with three copies: empty, then One, then Two. */
async function setUp() {
  const storage = new MemoryStorage();
  const first = device(storage);
  const { recoveryKey } = await first.session.setup('MacBook');
  await first.session.save(add('One'));
  await first.session.save(add('Two'));
  const identity = await ageOps.unwrapWithPassphrase(
    recoveryKey,
    storage.objects.get(RECOVERY_KEY)!.bytes,
  );
  const recipient = await ageOps.recipientOf(identity);
  const bytesOf = (n: number) => storage.objects.get(vaultKey(n))!.bytes;
  const text = (value: string) => ageOps.encrypt(recipient, new TextEncoder().encode(value));
  return { storage, recoveryKey, bytesOf, text, ...first };
}

afterEach(() => vi.unstubAllGlobals());

/** Crypto that works, except for the next `times` decrypts after `fail`. */
function flaky() {
  let left = 0;
  let error = new Error();
  const crypto: VaultCrypto = {
    ...ageOps,
    decrypt: (identity, data) =>
      left-- > 0 ? Promise.reject(error) : ageOps.decrypt(identity, data),
  };
  return {
    crypto,
    fail: (next: Error, times: number) => {
      error = next;
      left = times;
    },
  };
}

const garbage = () => crypto.getRandomValues(new Uint8Array(300));

type World = Awaited<ReturnType<typeof setUp>>;
const damage: [string, (w: World) => Promise<Uint8Array>][] = [
  ['garbage', async () => garbage()],
  ['empty', async () => new Uint8Array()],
  ['cut short', async (w) => w.bytesOf(3).slice(0, -20)],
  ['valid age around broken JSON', async (w) => w.text('{"format": 2, "cred')],
  ['valid age around something else', async (w) => w.text('{"hello": true}')],
  ['no credentials', async (w) => w.text('{"format": 2, "credentials": null, "settings": {}}')],
  [
    'a list of credentials',
    async (w) => w.text('{"format": 2, "credentials": [], "settings": {}}'),
  ],
  [
    'another vault’s copy',
    async () => {
      const other = await ageOps.generateIdentity();
      return ageOps.encrypt(other.recipient, new TextEncoder().encode('{}'));
    },
  ],
];

describe('a damaged newest copy', () => {
  it.each(damage)('%s: asks, then opens the newest copy that does', async (_name, make) => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), await make(w));
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    expect(session.getSnapshot().vault).toBeUndefined();
    expect(question(session)).toMatchObject({
      kind: 'damaged',
      damaged: { version: 4 },
      older: { version: 3, savedAt: w.session.getSnapshot().vault?.savedAt },
      tried: 1,
    });

    await session.openAnyway();
    const snap = session.getSnapshot();
    expect(snap.status.kind).toBe('unlocked');
    expect(snap.version).toBe(3);
    expect(names(session)).toEqual(['one', 'two']);
    expect(snap.readOnly).toMatchObject({
      reason: 'damaged',
      damaged: { version: 4 },
      shown: { version: 3 },
    });
  });

  it('goes past two damaged copies in a row', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(3), garbage());
    w.storage.tamper(vaultKey(4), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    expect(question(session)).toMatchObject({ older: { version: 2 }, tried: 2 });
    await session.openAnyway();
    expect(names(session)).toEqual(['one']);
  });

  it('says so when no copy opens, and stays locked', async () => {
    const w = await setUp();
    for (const n of [1, 2, 3]) w.storage.tamper(vaultKey(n), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    const asked = question(session);
    expect(asked).toMatchObject({ kind: 'damaged', damaged: { version: 3 }, tried: 2 });
    expect(asked).not.toHaveProperty('older');
    await expect(session.openAnyway()).rejects.toThrow(DamagedVaultError);
    expect(session.getSnapshot().status.kind).toBe('locked');
  });

  it('tries one at a time, newest first, up to the limit', async () => {
    const w = await setUp();
    const last = MAX_LOOK_BACK + 5;
    for (let n = 2; n <= last; n++) w.storage.tamper(vaultKey(n), garbage());
    const { session } = device(w.storage);
    await session.start();
    w.storage.gets = [];
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    // Each is read again from fresh bytes before it counts as damaged.
    const [, ...older] = w.storage.gets.filter((key) => key.startsWith('vault/'));
    expect(older).toEqual(
      Array.from({ length: MAX_LOOK_BACK }, (_, i) => vaultKey(last - 1 - i)).flatMap((key) => [
        key,
        key,
      ]),
    );
    expect(question(session)).toMatchObject({ tried: MAX_LOOK_BACK, untried: 4 });
    expect(question(session)).not.toHaveProperty('older');
  });

  it('goes on looking, one press at a time, until one opens', async () => {
    const w = await setUp();
    const last = 2 * MAX_LOOK_BACK + 5;
    for (let n = 3; n <= last; n++) w.storage.tamper(vaultKey(n), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    expect(question(session)).toMatchObject({ tried: 20, untried: 24 });
    await session.lookFurther();
    expect(question(session)).toMatchObject({ tried: 40, untried: 4 });
    expect(question(session)).not.toHaveProperty('older');
    await session.lookFurther();
    expect(question(session)).toMatchObject({ tried: 43, older: { version: 2 } });
    await session.openAnyway();
    expect(names(session)).toEqual(['one']);
    await session.makeNewest();
    expect(session.getSnapshot().version).toBe(last + 1);
  });

  it('keeps its place when looking further fails, and stops when locked', async () => {
    const w = await setUp();
    for (let n = 2; n <= 25; n++) w.storage.tamper(vaultKey(n), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    w.storage.offline = true;
    await expect(session.lookFurther()).rejects.toThrow(OfflineError);
    expect(question(session)).toMatchObject({ tried: 20, untried: 4 });
    w.storage.offline = false;
    const looking = session.lookFurther();
    session.lock();
    await looking;
    expect(question(session)).toBeUndefined();
    // A new unlock goes on from the copies already found damaged.
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    expect(question(session)).toMatchObject({ older: { version: 1 } });
  });

  it('forgets the vault key when the person says no, or never answers', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    const { session, host } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    session.cancelOpening();
    expect(question(session)).toBeUndefined();
    await expect(session.openAnyway()).rejects.toThrow('There is no question to answer.');

    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    host.advance(QUESTION_TIMEOUT_MS);
    expect(question(session)).toBeUndefined();
    expect(host.timerCount).toBe(0);
    await expect(session.openAnyway()).rejects.toThrow('There is no question to answer.');
  });
});

describe('not damage', () => {
  it('a newer format stops, as the newest copy or behind a damaged one', async () => {
    const w = await setUp();
    const newer = await w.text(JSON.stringify({ format: VAULT_FORMAT + 1 }));
    w.storage.tamper(vaultKey(4), newer);
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(VaultFormatError);
    expect(question(session)).toBeUndefined();

    w.storage.tamper(vaultKey(5), garbage());
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(VaultFormatError);
    expect(question(session)).toBeUndefined();
  });

  it('a wrong recovery key', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA')).rejects.toThrow(
      WrongRecoveryKeyError,
    );
    expect(question(session)).toBeUndefined();
  });

  it.each<[string, () => Error]>([
    ['no network', () => new OfflineError()],
    ['a refused sign-in', () => new ApiRequestError(401, 'unauthorized')],
    ['a server error', () => new ApiRequestError(500, undefined)],
  ])('%s, for the newest copy or an older one', async (_name, make) => {
    const failure = make();
    const w = await setUp();
    const { session } = device(w.storage);
    await session.start();
    w.storage.tamper(vaultKey(4), garbage());
    const get = w.storage.get.bind(w.storage);
    for (const failing of [4, 3]) {
      w.storage.get = (key) => (key === vaultKey(failing) ? Promise.reject(failure) : get(key));
      // oxlint-disable-next-line no-await-in-loop
      await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toBe(failure);
      expect(question(session)).toBeUndefined();
    }
  });

  it('a download that isn’t the size the server lists', async () => {
    const w = await setUp();
    const { session } = device(w.storage);
    await session.start();
    w.storage.tamper(vaultKey(4), w.bytesOf(3));
    const get = w.storage.get.bind(w.storage);
    w.storage.get = async (key) =>
      key === vaultKey(4) ? new TextEncoder().encode('<html>Sign in</html>') : get(key);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(
      'didn’t download whole',
    );
    expect(question(session)).toBeUndefined();
  });

  it('a crypto worker that died', async () => {
    const w = await setUp();
    const stopped: VaultCrypto = {
      ...ageOps,
      decrypt: () => Promise.reject(new CryptoStoppedError()),
    };
    const { session } = device(w.storage, { crypto: stopped });
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(CryptoStoppedError);
    expect(question(session)).toBeUndefined();
  });

  it.each<[string, () => Error]>([
    ['no memory left', () => new RangeError('Array buffer allocation failed')],
    ['a request the worker can’t be sent', () => new DOMException('x', 'DataCloneError')],
    ['an error nobody knows', () => new Error('something new')],
  ])('%s: an ordinary error, and a retry opens it', async (_name, make) => {
    const w = await setUp();
    const { crypto, fail } = flaky();
    const { session } = device(w.storage, { crypto });
    fail(make(), 1);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(OpenFailedError);
    expect(question(session)).toBeUndefined();
    await session.unlockWithRecovery(w.recoveryKey);
    expect(session.getSnapshot().readOnly).toBeUndefined();
    expect(names(session)).toEqual(['one', 'two']);

    // The same while open: the copy on screen stays writable.
    await w.session.save(add('Three'));
    fail(make(), 1);
    await session.refresh();
    expect(session.getSnapshot().readOnly).toBeUndefined();
    expect(session.getSnapshot().sync.kind).toBe('error');
    await session.refresh();
    expect(names(session)).toEqual(['one', 'two', 'three']);
  });

  it('a postMessage that throws', async () => {
    const w = await setUp();
    vi.stubGlobal(
      'Worker',
      class extends EventTarget {
        postMessage() {
          throw new RangeError('Out of memory');
        }
      },
    );
    const worker = new WorkerCrypto();
    const crypto = { ...ageOps, decrypt: worker.decrypt.bind(worker) };
    const { session } = device(w.storage, { crypto });
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(OpenFailedError);
    expect(question(session)).toBeUndefined();
  });

  it('a copy that fails once and then opens', async () => {
    const w = await setUp();
    const { crypto, fail } = flaky();
    const { session } = device(w.storage, { crypto });
    fail(new DamagedFileError(), 1);
    await session.unlockWithRecovery(w.recoveryKey);
    expect(session.getSnapshot().readOnly).toBeUndefined();
    expect(names(session)).toEqual(['one', 'two']);
  });

  it('bytes that arrive wrong once', async () => {
    const w = await setUp();
    const { session, seen } = device(w.storage);
    await session.start();
    await w.session.save(add('Three'));
    const get = w.storage.get.bind(w.storage);
    let wrong = 1;
    w.storage.get = async (key) => {
      const bytes = await get(key);
      if (key === vaultKey(4) && wrong-- > 0) bytes.fill(0);
      return bytes;
    };
    await session.unlockWithRecovery(w.recoveryKey);
    expect(names(session)).toEqual(['one', 'two', 'three']);
    session.lock();
    // Only the right bytes were remembered.
    const again = device(w.storage, { seen });
    await again.session.unlockWithRecovery(w.recoveryKey);
    expect(again.session.getSnapshot().status.kind).toBe('unlocked');
  });
});

/** A device reading copy 3 because copy 4 is damaged. */
async function readOnly(crypto?: VaultCrypto) {
  const w = await setUp();
  w.storage.tamper(vaultKey(4), garbage());
  const other = device(w.storage, { crypto });
  await other.session.unlockWithRecovery(w.recoveryKey).catch(() => undefined);
  await other.session.openAnyway();
  return { ...w, first: w.session, ...other };
}

describe('while read only', () => {
  it('refuses every write, and still reads', async () => {
    const w = await setUp();
    const id = await w.session.putFile(new Uint8Array([1, 2, 3]));
    w.storage.tamper(vaultKey(4), garbage());
    await w.session.refresh();
    const before = [...w.storage.objects.keys()];
    const slot = { slotId: 'x', type: 'cli', label: 'Mac' } as const;
    const attempts = [
      () => w.session.save(add('Three')),
      () => w.session.putFile(new Uint8Array([1])),
      () => w.session.addPasskey('Phone'),
      () => w.session.addSlot(slot, async () => new Uint8Array([1])),
      () => w.session.removeSlot('recovery'),
    ];
    for (const attempt of attempts) {
      // oxlint-disable-next-line no-await-in-loop
      await expect(attempt()).rejects.toThrow(ReadOnlyError);
    }
    expect([...w.storage.objects.keys()]).toEqual(before);
    expect(await w.session.readFile(id)).toEqual(new Uint8Array([1, 2, 3]));
    expect((await w.session.exportBackup()).size).toBeGreaterThan(0);
  });

  it('makes the open copy the newest on top of the damaged one, which stays', async () => {
    const { session, storage, bytesOf, first } = await readOnly();
    const damaged = bytesOf(4);
    await session.makeNewest();
    expect(storage.puts.at(-1)).toBe(vaultKey(5));
    expect(bytesOf(4)).toEqual(damaged);
    expect(session.getSnapshot()).toMatchObject({ version: 5, readOnly: undefined });
    await session.save(add('Three'));
    await first.refresh();
    expect(names(first)).toEqual(['one', 'two', 'three']);
    expect(first.getSnapshot().readOnly).toBeUndefined();
  });

  it('takes the other device’s copy when it saved one first', async () => {
    const { session, first, storage } = await readOnly();
    await first.refresh();
    storage.beforePut = async () => {
      await first.makeNewest();
      await first.save(add('Theirs'));
    };
    await expect(session.makeNewest()).rejects.toThrow(NewestChangedError);
    expect(names(session)).toEqual(['one', 'two', 'theirs']);
    expect(session.getSnapshot().readOnly).toBeUndefined();
    expect(storage.objects.has(vaultKey(7))).toBe(false);
  });

  it('doesn’t save over a damaged copy that was put right meanwhile', async () => {
    const { session, storage, text, bytesOf } = await readOnly();
    const doc = JSON.stringify({ ...session.getSnapshot().vault, savedAt: '2026-12-05T00:00:00Z' });
    // Same number, so this device asks before it takes it: it saw other bytes there.
    storage.tamper(vaultKey(4), await text(doc));
    const kept = bytesOf(4);
    await expect(session.makeNewest()).rejects.toThrow(NewestChangedError);
    expect(storage.objects.has(vaultKey(5))).toBe(false);
    expect(bytesOf(4)).toEqual(kept);
    expect(session.getSnapshot().readOnly?.reason).toBe('went-back');
  });

  it('opens the newest instead when it opens after all, and writes nothing', async () => {
    const w = await setUp();
    await w.session.save(add('Three'));
    const { crypto, fail } = flaky();
    const { session, seen } = device(w.storage, { crypto });
    fail(new DamagedFileError(), 2);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    await session.openAnyway();
    expect(names(session)).toEqual(['one', 'two']);
    expect(await session.makeNewest()).toBe('opened');
    expect(names(session)).toEqual(['one', 'two', 'three']);
    expect(session.getSnapshot()).toMatchObject({ version: 4, readOnly: undefined });
    expect(w.storage.objects.has(vaultKey(5))).toBe(false);
    session.lock();
    const again = device(w.storage, { seen });
    await again.session.unlockWithRecovery(w.recoveryKey);
    expect(names(again.session)).toEqual(['one', 'two', 'three']);
  });

  it('writes nothing when it can’t tell whether the newest is still damaged', async () => {
    const { crypto, fail } = flaky();
    const { session, storage } = await readOnly(crypto);
    fail(new RangeError('Array buffer allocation failed'), 1);
    await expect(session.makeNewest()).rejects.toThrow(OpenFailedError);
    expect(storage.objects.has(vaultKey(5))).toBe(false);
    expect(await session.makeNewest()).toBe('saved');
  });

  it('asks again about the same damaged bytes under a new number', async () => {
    const { session, storage, bytesOf } = await readOnly();
    storage.tamper(vaultKey(5), bytesOf(4));
    await expect(session.makeNewest()).rejects.toThrow(NewestChangedError);
    expect(session.getSnapshot().readOnly).toMatchObject({
      damaged: { version: 5 },
      shown: { version: 3 },
      untried: 0,
    });
    expect(await session.makeNewest()).toBe('saved');
    expect(storage.puts.at(-1)).toBe(vaultKey(6));
  });

  it('a new lock ends it', async () => {
    const { session } = await readOnly();
    session.lock();
    expect(session.getSnapshot().readOnly).toBeUndefined();
    expect(session.getSnapshot().vault).toBeUndefined();
  });
});

describe('damage found while open', () => {
  it('a refresh keeps the open copy, read only, and looks behind it once', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    await w.session.refresh();
    const snap = w.session.getSnapshot();
    expect(names(w.session)).toEqual(['one', 'two']);
    expect(snap.readOnly).toMatchObject({ reason: 'damaged', shown: { version: 3 } });
    expect(snap.sync.kind).toBe('idle');
    w.storage.gets = [];
    await w.session.refresh();
    expect(w.storage.gets).toEqual([]);
    expect(w.session.getSnapshot().readOnly).toEqual(snap.readOnly);
  });

  it('takes good copies saved between the open one and the damaged one', async () => {
    const w = await setUp();
    const other = device(w.storage);
    await other.session.unlockWithRecovery(w.recoveryKey);
    await other.session.save(add('Three'));
    w.storage.tamper(vaultKey(5), garbage());
    await w.session.refresh();
    expect(names(w.session)).toEqual(['one', 'two', 'three']);
    expect(w.session.getSnapshot().readOnly).toMatchObject({ shown: { version: 4 } });
  });

  it('never makes the open copy the newest while newer ones weren’t tried', async () => {
    const w = await setUp();
    const other = device(w.storage);
    await other.session.unlockWithRecovery(w.recoveryKey);
    await other.session.save(add('Three'));
    for (let n = 5; n <= 27; n++) w.storage.tamper(vaultKey(n), garbage());
    await w.session.refresh();
    expect(w.session.getSnapshot().readOnly).toMatchObject({ shown: { version: 3 }, untried: 3 });
    await expect(w.session.makeNewest()).rejects.toThrow(UntriedCopiesError);
    // One more junk copy doesn't start the search over.
    w.storage.tamper(vaultKey(28), garbage());
    await w.session.lookFurther();
    expect(names(w.session)).toEqual(['one', 'two', 'three']);
    expect(w.session.getSnapshot().readOnly).toMatchObject({
      damaged: { version: 28 },
      shown: { version: 4 },
      untried: 0,
    });
    await w.session.makeNewest();
    expect(w.storage.puts.at(-1)).toBe(vaultKey(29));
  });

  it('a save that meets it fails, writes nothing, and turns read only', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    await expect(w.session.save(add('Three'))).rejects.toThrow(DamagedVaultError);
    expect(w.storage.objects.has(vaultKey(5))).toBe(false);
    expect(names(w.session)).toEqual(['one', 'two']);
    expect(w.session.getSnapshot().readOnly?.reason).toBe('damaged');
  });
});

/** A device that saw copy 3, then locked. */
async function seenThree() {
  const w = await setUp();
  const { session, seen } = device(w.storage);
  await session.unlockWithRecovery(w.recoveryKey);
  session.lock();
  return { ...w, session, seen };
}

describe('a server that went back', () => {
  it('asks about a lower number, then remembers the new state', async () => {
    const w = await seenThree();
    w.storage.objects.delete(vaultKey(3));
    await expect(w.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
    expect(question(w.session)).toMatchObject({
      kind: 'went-back',
      change: 'older',
      seen: 3,
      server: { version: 2 },
    });
    expect(w.session.getSnapshot().vault).toBeUndefined();
    await w.session.openAnyway();
    expect(names(w.session)).toEqual(['one']);
    expect(w.session.getSnapshot().readOnly).toBeUndefined();
    await w.session.save(add('Again'));

    const reopened = device(w.storage, { seen: w.seen });
    await reopened.session.unlockWithRecovery(w.recoveryKey);
    expect(names(reopened.session)).toEqual(['one', 'again']);
  });

  it('keeps asking until the person says yes', async () => {
    const w = await seenThree();
    w.storage.objects.delete(vaultKey(3));
    for (const _ of [1, 2]) {
      const again = device(w.storage, { seen: w.seen });
      // oxlint-disable-next-line no-await-in-loop
      await expect(again.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
      again.session.cancelOpening();
    }
  });

  it('asks about other bytes under the same number', async () => {
    const w = await seenThree();
    w.storage.tamper(vaultKey(3), w.bytesOf(2));
    await expect(w.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
    expect(question(w.session)).toMatchObject({ change: 'changed', seen: 3 });
    await w.session.openAnyway();
    expect(names(w.session)).toEqual(['one']);
  });

  it('asks about the damage next when the copy it went back to is damaged', async () => {
    const w = await seenThree();
    w.storage.objects.delete(vaultKey(3));
    w.storage.tamper(vaultKey(2), garbage());
    await expect(w.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
    await expect(w.session.openAnyway()).rejects.toThrow(DamagedVaultError);
    expect(question(w.session)).toMatchObject({ kind: 'damaged', older: { version: 1 } });
    await w.session.openAnyway();
    expect(w.session.getSnapshot().readOnly?.reason).toBe('damaged');
  });

  it('while open: keeps the open copy, read only, and a save writes nothing', async () => {
    const w = await setUp();
    w.storage.objects.delete(vaultKey(3));
    await expect(w.session.save(add('Three'))).rejects.toThrow(WentBackError);
    expect(names(w.session)).toEqual(['one', 'two']);
    expect(w.session.getSnapshot().readOnly).toMatchObject({
      reason: 'went-back',
      server: { version: 2 },
      shown: { version: 3 },
    });
    expect(w.storage.objects.has(vaultKey(3))).toBe(false);
    await expect(w.session.makeNewest()).rejects.toThrow(NewestChangedError);
  });

  it('says nothing on a first visit, or when newer copies arrived', async () => {
    const w = await seenThree();
    const other = device(w.storage);
    await other.session.unlockWithRecovery(w.recoveryKey);
    await other.session.save(add('Three'));
    await w.session.unlockWithRecovery(w.recoveryKey);
    expect(w.session.getSnapshot().status.kind).toBe('unlocked');
  });

  it('says nothing when another tab saves and remembers a newer copy mid-refresh', async () => {
    const w = await setUp();
    const tab = device(w.storage, { seen: w.seen });
    await tab.session.unlockWithRecovery(w.recoveryKey);
    const list = w.storage.list.bind(w.storage);
    let once = true;
    w.storage.list = async (prefix) => {
      const listed = await list(prefix);
      if (once && prefix === 'vault/') {
        once = false;
        await w.session.save(add('Three'));
      }
      return listed;
    };
    await tab.session.refresh();
    expect(tab.session.getSnapshot().readOnly).toBeUndefined();
    await tab.session.refresh();
    expect(names(tab.session)).toEqual(['one', 'two', 'three']);
  });
});

describe('a save checks what it goes on top of', () => {
  it('re-applies on another copy with the same number', async () => {
    const w = await setUp();
    const tab = device(w.storage, { seen: w.seen });
    await tab.session.unlockWithRecovery(w.recoveryKey);
    // The server goes back to copy 2; the person accepts it in one tab and saves copy 3 again.
    w.storage.objects.delete(vaultKey(3));
    w.session.lock();
    await expect(w.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
    await w.session.openAnyway();
    await w.session.save(add('Theirs'));

    await tab.session.save(add('Mine'));
    expect(names(tab.session)).toContain('theirs');
    expect(names(tab.session)).toContain('mine');
    expect(tab.session.getSnapshot().version).toBe(4);
  });

  it('stops when this device had not agreed to the other copy', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(3), w.bytesOf(2));
    await expect(w.session.save(add('Mine'))).rejects.toThrow(WentBackError);
    expect(w.storage.objects.has(vaultKey(4))).toBe(false);
    expect(w.session.getSnapshot().readOnly).toMatchObject({ change: 'changed' });
  });

  it('costs one listing, and no download', async () => {
    const w = await setUp();
    w.storage.gets = [];
    w.storage.lists = [];
    w.storage.puts = [];
    await w.session.save(add('Three'));
    await w.session.save(add('Four'));
    expect(w.storage.gets).toEqual([]);
    expect(w.storage.lists).toEqual([VAULT_PREFIX, VAULT_PREFIX]);
    expect(w.storage.puts).toEqual([vaultKey(4), vaultKey(5)]);
  });
});

describe('locking while the vault is opening', () => {
  it('ends locked right after a yes', async () => {
    const w = await seenThree();
    w.storage.objects.delete(vaultKey(3));
    await expect(w.session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(WentBackError);
    const opening = w.session.openAnyway();
    w.session.lock();
    await expect(opening).rejects.toThrow(PasskeyCancelledError);
    expect(w.session.getSnapshot().status.kind).toBe('locked');
    expect(w.session.getSnapshot().vault).toBeUndefined();
    expect(question(w.session)).toBeUndefined();
  });

  it.each(['the vault is read', 'the copy is decrypted'])('ends locked while %s', async (when) => {
    const w = await setUp();
    let session: Session | undefined;
    const crypto: VaultCrypto = {
      ...ageOps,
      decrypt(identity, data) {
        if (when === 'the copy is decrypted') session?.lock();
        return ageOps.decrypt(identity, data);
      },
    };
    const other = device(w.storage, { crypto });
    session = other.session;
    await session.start();
    const list = w.storage.list.bind(w.storage);
    w.storage.list = (prefix) => {
      if (when === 'the vault is read') other.session.lock();
      return list(prefix);
    };
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(PasskeyCancelledError);
    expect(session.getSnapshot().status.kind).toBe('locked');
    expect(session.getSnapshot().vault).toBeUndefined();
    expect(other.host.timerCount).toBe(0);
  });

  it('asks nothing when the newest is damaged', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    const { session, host } = device(w.storage);
    await session.start();
    const opening = session.unlockWithRecovery(w.recoveryKey);
    session.lock();
    await expect(opening).rejects.toThrow(PasskeyCancelledError);
    expect(question(session)).toBeUndefined();
    expect(host.timerCount).toBe(0);
  });
});

const unknown = (session: Session) => session.getSnapshot().unknownSlots;

describe('slots the open vault doesn’t list', () => {
  it('shows a passkey left out by making an older copy the newest, and removes it', async () => {
    const w = await setUp();
    await w.session.addPasskey('Phone');
    const phone = w.passkeys.created[1]!.slotId;
    expect(unknown(w.session)).toEqual([]);
    w.storage.tamper(vaultKey(4), garbage());
    const { session } = device(w.storage);
    await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
    await session.openAnyway();
    await expect(session.removeSlot(phone)).rejects.toThrow(ReadOnlyError);
    await session.makeNewest();
    expect(unknown(session)).toEqual([
      {
        slotId: phone,
        type: 'passkey',
        uploaded: w.storage.objects.get(slotKey(phone))!.uploaded,
      },
    ]);

    await session.removeSlot(phone);
    expect(unknown(session)).toEqual([]);
    expect(w.storage.objects.has(slotKey(phone))).toBe(false);
    expect(w.storage.objects.has(vaultKey(6))).toBe(false);
  });

  it('tells a CLI from a passkey, and never lists the recovery slot', async () => {
    const w = await setUp();
    const cli = 'age-encryption.org/v1\n-> p256tag AAAA BBBB\nCCCC\n--- DDDD\n';
    w.storage.tamper(slotKey('0'.repeat(26)), new TextEncoder().encode(cli));
    await w.session.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.type !== 'recovery');
    });
    await w.session.refresh();
    expect(unknown(w.session)).toMatchObject([{ slotId: '0'.repeat(26), type: 'cli' }]);
    w.session.lock();
    expect(unknown(w.session)).toBeUndefined();
  });

  it('an unknown passkey doesn’t let the last known one go', async () => {
    const w = await setUp();
    w.storage.tamper(slotKey('0'.repeat(26)), garbage());
    await w.session.refresh();
    await expect(w.session.removeSlot(w.passkeys.created[0]!.slotId)).rejects.toThrow(
      'last passkey',
    );
    await w.session.removeSlot('0'.repeat(26));
    expect(unknown(w.session)).toEqual([]);
  });

  it('adding a passkey leaves no file when its save meets a damaged copy', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    await expect(w.session.addPasskey('Phone')).rejects.toThrow(DamagedVaultError);
    expect(w.storage.objects.has(slotKey(w.passkeys.created[1]!.slotId))).toBe(false);
    expect(unknown(w.session)).toEqual([]);
  });

  it('and shows the file when it can’t be removed, or the save’s answer was lost', async () => {
    const w = await setUp();
    w.storage.tamper(vaultKey(4), garbage());
    w.storage.delete = () => Promise.reject(new ApiRequestError(500, undefined));
    await expect(w.session.addPasskey('Phone')).rejects.toThrow(DamagedVaultError);
    await w.session.refresh();
    expect(unknown(w.session)).toMatchObject([{ slotId: w.passkeys.created[1]!.slotId }]);

    const x = await setUp();
    x.storage.beforePut = async () => {
      x.storage.beforePut = async () => {
        throw new OfflineError();
      };
    };
    await expect(x.session.addPasskey('Phone')).rejects.toThrow(OfflineError);
    await x.session.refresh();
    expect(unknown(x.session)).toMatchObject([{ slotId: x.passkeys.created[1]!.slotId }]);
  });

  it('a passkey another device is just adding isn’t unknown, and is never removed as one', async () => {
    const w = await setUp();
    const b = device(w.storage);
    await b.session.unlockWithRecovery(w.recoveryKey);
    w.storage.now = () => b.host.time;
    let duringAdd: unknown;
    // Between the slot file and the vault that lists it.
    w.storage.beforePut = async () => {
      w.storage.beforePut = async () => {
        await b.session.refresh();
        duringAdd = unknown(b.session);
      };
    };
    await w.session.addPasskey('Phone');
    const phone = w.passkeys.created[1]!.slotId;
    expect(duringAdd).toEqual([]);
    await expect(b.session.removeSlot(phone)).rejects.toThrow(SlotListedError);
    expect(w.storage.objects.has(slotKey(phone))).toBe(true);
    expect(b.session.getSnapshot().vault?.slots.some((s) => s.slotId === phone)).toBe(true);
    await b.session.refresh();
    expect(unknown(b.session)).toEqual([]);
  });

  it('a file nobody lists shows once it is old enough', async () => {
    const w = await setUp();
    w.storage.now = () => w.host.time;
    w.storage.tamper(slotKey('0'.repeat(26)), garbage());
    await w.session.refresh();
    expect(unknown(w.session)).toEqual([]);
    w.host.sleep(UNKNOWN_SLOT_AGE_MS);
    await w.session.refresh();
    expect(unknown(w.session)).toHaveLength(1);
  });

  it('one removed on another device doesn’t show after a save here', async () => {
    const w = await setUp();
    await w.session.addPasskey('Phone');
    const b = device(w.storage);
    await b.session.unlockWithRecovery(w.recoveryKey);
    await w.session.removeSlot(w.passkeys.created[1]!.slotId);
    await b.session.save(add('Three'));
    expect(unknown(b.session)).toEqual([]);
    await b.session.refresh();
    expect(unknown(b.session)).toEqual([]);
  });

  it('removing an unknown one offline removes nothing and says so', async () => {
    const w = await setUp();
    w.storage.tamper(slotKey('0'.repeat(26)), garbage());
    await w.session.refresh();
    w.storage.offline = true;
    await expect(w.session.removeSlot('0'.repeat(26))).rejects.toThrow('Can’t reach Keys.');
    expect(w.storage.objects.has(slotKey('0'.repeat(26)))).toBe(true);
  });
});

it('a copy deleted on the server while looking is passed over', async () => {
  const w = await setUp();
  w.storage.tamper(vaultKey(4), garbage());
  w.storage.tamper(vaultKey(5), garbage());
  const { session } = device(w.storage);
  const get = w.storage.get.bind(w.storage);
  w.storage.get = (key) => {
    if (key === vaultKey(4)) w.storage.objects.delete(key);
    return get(key);
  };
  await expect(session.unlockWithRecovery(w.recoveryKey)).rejects.toThrow(DamagedVaultError);
  await session.openAnyway();
  expect(session.getSnapshot().version).toBe(3);
});
