import { describe, expect, it } from 'vitest';

import { appendVersion } from '@/core/merge';
import { VAULT_FORMAT, type VaultDoc } from '@/core/model';

import { RECOVERY_KEY, vaultKey } from '../../shared/objects';
import { ageOps } from './age-ops';
import { CryptoStoppedError, type VaultCrypto } from './crypto';
import {
  DamagedVaultError,
  MAX_LOOK_BACK,
  NewestChangedError,
  QUESTION_TIMEOUT_MS,
  ReadOnlyError,
  Session,
  VaultFormatError,
  WentBackError,
  WrongRecoveryKeyError,
} from './session';
import { ApiRequestError, OfflineError, SeenCopies } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

let dbCount = 0;

function device(storage: MemoryStorage, options: { seen?: SeenCopies; crypto?: VaultCrypto } = {}) {
  const host = new FakeHost();
  const seen = options.seen ?? new SeenCopies(`damaged-test-${dbCount++}`);
  const session = new Session({
    storage,
    seen,
    crypto: options.crypto ?? ageOps,
    passkeys: new FakePasskeys(),
    rpId: 'localhost',
    host,
    recoveryLogN: TEST_SCRYPT_LOG_N,
  });
  return { session, host, seen };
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

const garbage = () => crypto.getRandomValues(new Uint8Array(300));

type World = Awaited<ReturnType<typeof setUp>>;
const damage: [string, (w: World) => Promise<Uint8Array>][] = [
  ['garbage', async () => garbage()],
  ['empty', async () => new Uint8Array()],
  ['cut short', async (w) => w.bytesOf(3).slice(0, -20)],
  ['valid age around broken JSON', async (w) => w.text('{"format": 2, "cred')],
  ['valid age around something else', async (w) => w.text('{"hello": true}')],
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
    expect(w.storage.gets).toEqual(
      Array.from({ length: MAX_LOOK_BACK }, (_, i) => vaultKey(last - 1 - i)),
    );
    expect(question(session)).toMatchObject({ tried: MAX_LOOK_BACK });
    expect(question(session)).not.toHaveProperty('older');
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
});

/** A device reading copy 3 because copy 4 is damaged. */
async function readOnly() {
  const w = await setUp();
  w.storage.tamper(vaultKey(4), garbage());
  const other = device(w.storage);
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
