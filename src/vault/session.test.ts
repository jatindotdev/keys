import { describe, expect, it, vi } from 'vitest';

import { appendVersion, currentVersion, hasConflict } from '@/core/merge';
import type { VaultDoc } from '@/core/model';

import { RECOVERY_KEY, vaultKey } from '../../shared/objects';
import { ageOps } from './age-ops';
import { PasskeyCancelledError } from './passkeys';
import {
  EditsOfflineError,
  IDLE_CHECK_INTERVAL_MS,
  LastPasskeyError,
  LockedError,
  MAX_SAVE_ATTEMPTS,
  REFRESH_INTERVAL_MS,
  SaveFailedError,
  Session,
  WrongRecoveryKeyError,
} from './session';
import { CiphertextCache } from './storage';
import { FakeHost, FakePasskeys, MemoryStorage, TEST_SCRYPT_LOG_N } from './test/fakes';

const RP = 'localhost';
const MINUTE = 60_000;
let dbCount = 0;

function device(
  storage: MemoryStorage,
  passkeys = new FakePasskeys(),
  cache?: CiphertextCache,
  idleLock?: boolean,
) {
  const host = new FakeHost();
  const session = new Session({
    storage,
    cache: cache ?? new CiphertextCache(`session-test-${dbCount++}`),
    crypto: ageOps,
    passkeys,
    rpId: RP,
    host,
    recoveryLogN: TEST_SCRYPT_LOG_N,
    idleLock,
  });
  return { session, host, passkeys };
}

async function setUp() {
  const storage = new MemoryStorage();
  const first = device(storage);
  await first.session.start();
  const { recoveryKey } = await first.session.setup('MacBook');
  return { storage, recoveryKey, ...first };
}

function addCredential(name: string) {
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

function rename(id: string, name: string) {
  return (draft: VaultDoc) => {
    const c = draft.credentials[id]!;
    const { versionId: _v, parents: _p, createdAt: _c, ...rest } = currentVersion(c);
    appendVersion(c, { ...rest, name });
  };
}

describe('setup', () => {
  it('starts empty when nothing is stored', async () => {
    const { session } = device(new MemoryStorage());
    await session.start();
    expect(session.getSnapshot().status).toEqual({ kind: 'empty' });
  });

  it('creates the slots and the first version, with two passkey prompts', async () => {
    const { storage, session, passkeys, recoveryKey } = await setUp();
    expect(passkeys.prompts).toBe(2);
    const slotKey = `keys/${passkeys.created[0]!.slotId}.age`;
    expect(storage.puts).toEqual([slotKey, vaultKey(1), RECOVERY_KEY]);
    const snap = session.getSnapshot();
    expect(snap.status).toEqual({ kind: 'unlocked' });
    expect(snap.version).toBe(1);
    expect(snap.vault?.slots.map((s) => s.type)).toEqual(['passkey', 'recovery']);
    expect(recoveryKey).toMatch(/^([A-HJ-NP-Z2-9]{4}-){6}[A-HJ-NP-Z2-9]{4}$/);
  });

  it('opens with the printed recovery key the way the age CLI would', async () => {
    const { storage, recoveryKey, session } = await setUp();
    const identity = await ageOps.unwrapWithPassphrase(
      recoveryKey,
      storage.objects.get(RECOVERY_KEY)!.bytes,
    );
    expect(identity).toMatch(/^AGE-SECRET-KEY-1/);
    const plain = await ageOps.decrypt(identity, storage.objects.get(vaultKey(1))!.bytes);
    const doc = JSON.parse(new TextDecoder().decode(plain)) as VaultDoc;
    expect(doc.vaultId).toBe(session.getSnapshot().vault?.vaultId);
  });

  it('refuses a second setup', async () => {
    const { session } = await setUp();
    await expect(session.setup('Again')).rejects.toThrow('A vault already exists.');
  });
});

describe('unlock', () => {
  it('shows a locked vault on another device', async () => {
    const { storage } = await setUp();
    const other = device(storage);
    await other.session.start();
    expect(other.session.getSnapshot().status).toEqual({
      kind: 'locked',
      passkeys: 1,
      hasRecovery: true,
    });
  });

  it('unlocks with the recovery key typed loosely', async () => {
    const { storage, recoveryKey, session } = await setUp();
    const other = device(storage);
    await other.session.unlockWithRecovery(` ${recoveryKey.replaceAll('-', '').toLowerCase()} `);
    expect(other.session.getSnapshot().status.kind).toBe('unlocked');
    expect(other.session.getSnapshot().vault?.vaultId).toBe(session.getSnapshot().vault?.vaultId);
  });

  it('refuses a wrong recovery key', async () => {
    const { storage } = await setUp();
    const other = device(storage);
    await expect(
      other.session.unlockWithRecovery('AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA'),
    ).rejects.toThrow(WrongRecoveryKeyError);
    await expect(other.session.unlockWithRecovery('not a key')).rejects.toThrow(
      WrongRecoveryKeyError,
    );
    expect(other.session.getSnapshot().status.kind).toBe('locked');
  });

  it('unlocks with a passkey and remembers it as a hint', async () => {
    const { storage, passkeys } = await setUp();
    const cache = new CiphertextCache(`session-test-${dbCount++}`);
    const other = device(storage, passkeys, cache);
    await other.session.unlockWithPasskey();
    expect(other.session.getSnapshot().status.kind).toBe('unlocked');
    expect((await cache.getHints(RP)).map((h) => h.slotId)).toEqual([passkeys.created[0]!.slotId]);
  });

  it('lets the UI cancel an open passkey prompt', async () => {
    const { storage, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.start();
    passkeys.hang = true;
    const promptsBefore = passkeys.prompts;
    const unlocking = other.session.unlockWithPasskey();
    // Cancel once the prompt is really open: unlocking reads storage first.
    while (passkeys.prompts === promptsBefore)
      await new Promise((resolve) => setTimeout(resolve, 1));
    other.session.cancelPasskey();
    await expect(unlocking).rejects.toThrow(PasskeyCancelledError);
    expect(other.session.getSnapshot().status.kind).toBe('locked');
  });

  it('honours a cancel pressed before the prompt opens', async () => {
    const { storage, passkeys } = await setUp();
    const other = device(storage, passkeys);
    await other.session.start();
    passkeys.hang = true;
    const promptsBefore = passkeys.prompts;
    const unlocking = other.session.unlockWithPasskey();
    other.session.cancelPasskey();
    await expect(unlocking).rejects.toThrow(PasskeyCancelledError);
    expect(passkeys.prompts).toBe(promptsBefore);
  });

  it('lock drops the vault and refuses edits', async () => {
    const { session, host } = await setUp();
    session.lock();
    expect(session.getSnapshot().vault).toBeUndefined();
    expect(session.getSnapshot().status.kind).toBe('locked');
    expect(host.timerCount).toBe(0);
    await expect(session.save(addCredential('X'))).rejects.toThrow(LockedError);
  });
});

describe('save', () => {
  it('writes the next version', async () => {
    const { session, storage } = await setUp();
    await session.save(addCredential('Stripe'));
    expect(storage.objects.has(vaultKey(2))).toBe(true);
    const snap = session.getSnapshot();
    expect(snap.version).toBe(2);
    expect(snap.sync.kind).toBe('idle');
    expect(Object.keys(snap.vault!.credentials)).toEqual(['stripe']);
  });

  it('runs saves one after another', async () => {
    const { session } = await setUp();
    await Promise.all([session.save(addCredential('A')), session.save(addCredential('B'))]);
    expect(session.getSnapshot().version).toBe(3);
    expect(Object.keys(session.getSnapshot().vault!.credentials).toSorted()).toEqual(['a', 'b']);
  });

  it('re-applies my change on top of a version another device saved first', async () => {
    const { session, storage, recoveryKey } = await setUp();
    const other = device(storage);
    await other.session.unlockWithRecovery(recoveryKey);
    await other.session.save(addCredential('Theirs'));
    await session.save(addCredential('Mine'));
    const snap = session.getSnapshot();
    expect(snap.version).toBe(3);
    expect(Object.keys(snap.vault!.credentials).toSorted()).toEqual(['mine', 'theirs']);
  });

  it('keeps both edits of one credential as two heads', async () => {
    const { session, storage, recoveryKey } = await setUp();
    await session.save(addCredential('Shared'));
    const other = device(storage);
    await other.session.unlockWithRecovery(recoveryKey);
    await other.session.save(rename('shared', 'Theirs'));
    await session.save(rename('shared', 'Mine'));
    const shared = session.getSnapshot().vault!.credentials.shared!;
    expect(hasConflict(shared)).toBe(true);
    expect(shared.versions).toHaveLength(3);
  });

  it('gives up after a bounded number of conflicts', async () => {
    const { session, storage } = await setUp();
    const original = storage.objects.get(vaultKey(1))!;
    let raced = 0;
    const race = (key: string) => {
      raced++;
      storage.objects.set(key, original);
      storage.beforePut = race;
      return Promise.resolve();
    };
    storage.beforePut = race;
    await expect(session.save(addCredential('X'))).rejects.toThrow(SaveFailedError);
    expect(raced).toBe(MAX_SAVE_ATTEMPTS);
    expect(session.getSnapshot().sync.kind).toBe('error');
    storage.beforePut = undefined;
  });
});

describe('offline', () => {
  it('shows the lock screen from the cache before the server answers', async () => {
    const storage = new MemoryStorage();
    const cache = new CiphertextCache(`session-test-${dbCount++}`);
    const first = device(storage, new FakePasskeys(), cache);
    await first.session.setup('MacBook');
    first.session.lock();

    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    const list = storage.list.bind(storage);
    storage.list = async (prefix) => {
      await gate;
      return list(prefix);
    };
    const later = device(storage, first.passkeys, cache);
    const started = later.session.start();
    await vi.waitFor(() => expect(later.session.getSnapshot().status.kind).toBe('locked'));
    release();
    await started;
    expect(later.session.getSnapshot().status.kind).toBe('locked');
  });

  it('unlocks and reads from the cache, and refuses edits', async () => {
    const storage = new MemoryStorage();
    const cache = new CiphertextCache(`session-test-${dbCount++}`);
    const first = device(storage, new FakePasskeys(), cache);
    const { recoveryKey } = await first.session.setup('MacBook');
    await first.session.save(addCredential('Cached'));
    first.session.lock();

    storage.offline = true;
    const later = device(storage, first.passkeys, cache);
    await later.session.start();
    expect(later.session.getSnapshot().sync).toEqual({ kind: 'offline' });
    expect(later.session.getSnapshot().status.kind).toBe('locked');
    await later.session.unlockWithRecovery(recoveryKey);
    expect(Object.keys(later.session.getSnapshot().vault!.credentials)).toEqual(['cached']);
    await expect(later.session.save(addCredential('No'))).rejects.toThrow(EditsOfflineError);
    await expect(later.session.putFile(new Uint8Array([1]))).rejects.toThrow(EditsOfflineError);

    later.session.lock();
    await later.session.unlockWithPasskey();
    expect(later.session.getSnapshot().status.kind).toBe('unlocked');
  });

  it('is unavailable when offline with nothing cached', async () => {
    const storage = new MemoryStorage();
    storage.offline = true;
    const { session } = device(storage);
    await session.start();
    expect(session.getSnapshot().status.kind).toBe('unavailable');
  });

  it('keeps only ciphertext in the cache', async () => {
    const storage = new MemoryStorage();
    const cache = new CiphertextCache(`session-test-${dbCount++}`);
    const { session } = device(storage, new FakePasskeys(), cache);
    await session.setup('MacBook');
    await session.save(addCredential('PlaintextMarker'));
    const vault = await cache.getVault();
    const text = new TextDecoder().decode(vault!.bytes);
    expect(text.startsWith('age-encryption.org/v1')).toBe(true);
    expect(text).not.toContain('PlaintextMarker');
    for (const bytes of Object.values(await cache.getSlots())) {
      expect(new TextDecoder().decode(bytes)).not.toContain('AGE-SECRET-KEY');
    }
  });

  it('goes back online on the next refresh', async () => {
    const { session, storage } = await setUp();
    storage.offline = true;
    await session.refresh();
    expect(session.getSnapshot().sync).toEqual({ kind: 'offline' });
    await expect(session.save(addCredential('X'))).rejects.toThrow(EditsOfflineError);
    storage.offline = false;
    await session.refresh();
    expect(session.getSnapshot().sync.kind).toBe('idle');
    await session.save(addCredential('X'));
  });
});

describe('refresh and auto-lock', () => {
  it('picks up a newer version from another device', async () => {
    const { session, storage, recoveryKey } = await setUp();
    const other = device(storage);
    await other.session.unlockWithRecovery(recoveryKey);
    await other.session.save(addCredential('Remote'));
    await session.refresh();
    expect(session.getSnapshot().version).toBe(2);
    expect(Object.keys(session.getSnapshot().vault!.credentials)).toEqual(['remote']);
  });

  it('refreshes on an interval while unlocked', async () => {
    const { session, storage, recoveryKey, host } = await setUp();
    const other = device(storage);
    await other.session.unlockWithRecovery(recoveryKey);
    await other.session.save(addCredential('Remote'));
    host.input();
    host.advance(REFRESH_INTERVAL_MS);
    await session.refresh();
    expect(session.getSnapshot().version).toBe(2);
  });

  it('locks after the idle limit and stays open while there is input', async () => {
    const { session, host } = await setUp();
    const limit = session.getSnapshot().vault!.settings.autoLockMinutes * MINUTE;
    host.advance(limit - IDLE_CHECK_INTERVAL_MS);
    host.input();
    host.advance(limit - IDLE_CHECK_INTERVAL_MS);
    expect(session.getSnapshot().status.kind).toBe('unlocked');
    host.advance(IDLE_CHECK_INTERVAL_MS * 2);
    expect(session.getSnapshot().status.kind).toBe('locked');
    expect(session.getSnapshot().vault).toBeUndefined();
  });

  it('never locks for idle time with idleLock off', async () => {
    const storage = new MemoryStorage();
    const { session, host } = device(storage, undefined, undefined, false);
    await session.start();
    await session.setup('MacBook');
    host.advance(10 * 60 * MINUTE);
    host.sleep(10 * 60 * MINUTE);
    host.focus();
    expect(session.getSnapshot().status.kind).toBe('unlocked');
  });

  it('locks as soon as a tab hidden past the limit comes back', async () => {
    const { session, host } = await setUp();
    const limit = session.getSnapshot().vault!.settings.autoLockMinutes * MINUTE;
    host.sleep(limit);
    host.focus();
    expect(session.getSnapshot().status.kind).toBe('locked');
  });
});

describe('passkeys and files', () => {
  it('adds a passkey slot and refuses to remove the last one', async () => {
    const { session, storage, passkeys } = await setUp();
    await session.addPasskey('Phone');
    const [first, second] = passkeys.created;
    expect(storage.objects.has(`keys/${second!.slotId}.age`)).toBe(true);
    expect(session.getSnapshot().vault!.slots.map((s) => s.label)).toEqual([
      'MacBook',
      'Recovery key',
      'Phone',
    ]);
    await session.removeSlot(first!.slotId);
    expect(storage.objects.has(`keys/${first!.slotId}.age`)).toBe(false);
    expect(session.getSnapshot().vault!.slots.map((s) => s.label)).toEqual([
      'Recovery key',
      'Phone',
    ]);
    await expect(session.removeSlot(second!.slotId)).rejects.toThrow(LastPasskeyError);
  });

  it('stores files encrypted and reads them back', async () => {
    const { session, storage } = await setUp();
    const bytes = new TextEncoder().encode('-----BEGIN PRIVATE KEY-----');
    const id = await session.putFile(bytes);
    const stored = new TextDecoder().decode(storage.objects.get(`files/${id}.age`)!.bytes);
    expect(stored).not.toContain('PRIVATE KEY');
    expect(await session.readFile(id)).toEqual(bytes);
  });

  it('exports every object as a tar', async () => {
    const { session, storage } = await setUp();
    await session.putFile(new Uint8Array([1, 2, 3]));
    const archive = new Uint8Array(await (await session.exportBackup()).arrayBuffer());
    const names: string[] = [];
    for (let offset = 0; offset + 512 <= archive.length;) {
      const name = new TextDecoder()
        .decode(archive.subarray(offset, offset + 100))
        .replace(/\0.*$/s, '');
      if (!name) break;
      names.push(name);
      const size = Number.parseInt(
        new TextDecoder().decode(archive.subarray(offset + 124, offset + 135)),
        8,
      );
      offset += 512 + Math.ceil(size / 512) * 512;
    }
    expect(names.toSorted()).toEqual([...storage.objects.keys()].toSorted());
  });
});
