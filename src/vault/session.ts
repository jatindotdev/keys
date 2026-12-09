import { rebase } from '@/core/merge';
import { upgradeVault } from '@/core/migrate';
import { emptyVault, newId, type SlotType, VAULT_FORMAT, type VaultDoc } from '@/core/model';

import {
  fileKey,
  FIRST_VAULT_VERSION,
  KEYS_PREFIX,
  MAX_OBJECT_BYTES,
  type ObjectInfo,
  RECOVERY_KEY,
  slotKey,
  VAULT_PREFIX,
  vaultKey,
  vaultVersion,
} from '../../shared/objects';
import { RECOVERY_SCRYPT_LOG_N } from './age-ops';
import type { VaultCrypto } from './crypto';
import { PasskeyCancelledError, type Passkeys } from './passkeys';
import { generateRecoveryKey, normalizeRecoveryKey } from './recovery';
import { isCliSlotFile } from './slots';
import { ConflictError, type ObjectStorage, OfflineError, type VaultCache } from './storage';
import { tar } from './tar';
import type { SessionSnapshot, SetupResult, VaultSession } from './types';

/** Save attempts (the first plus retries after conflicts) before giving up. */
export const MAX_SAVE_ATTEMPTS = 5;
/** How often an unlocked session checks the server for a newer version. */
export const REFRESH_INTERVAL_MS = 60_000;
/** How often the auto-lock deadline is checked. */
export const IDLE_CHECK_INTERVAL_MS = 15_000;
const MS_PER_MINUTE = 60_000;
const RECOVERY_SLOT_ID = 'recovery';
const RECOVERY_SLOT_LABEL = 'Recovery key';

/** The action needs an unlocked vault. */
export class LockedError extends Error {
  override name = 'LockedError';
  constructor() {
    super('Unlock Keys first.');
  }
}

/** Edits are refused while the server can't be reached. */
export class EditsOfflineError extends OfflineError {
  override name = 'EditsOfflineError';
  constructor() {
    super('You’re offline. Changes can’t be saved until you’re back online.');
  }
}

export class WrongRecoveryKeyError extends Error {
  override name = 'WrongRecoveryKeyError';
  constructor(options?: ErrorOptions) {
    super('That recovery key doesn’t open this vault.', options);
  }
}

export class LastPasskeyError extends Error {
  override name = 'LastPasskeyError';
  constructor() {
    super('You can’t remove your last passkey.');
  }
}

/** The vault was saved by a newer build of Keys. */
export class VaultFormatError extends Error {
  override name = 'VaultFormatError';
  constructor() {
    super('This vault was saved by a newer version of Keys. Reload to update.');
  }
}

export class SaveFailedError extends Error {
  override name = 'SaveFailedError';
  constructor() {
    super('Couldn’t save. Other devices kept saving first. Try again.');
  }
}

export class FileTooLargeError extends Error {
  override name = 'FileTooLargeError';
  constructor() {
    super('That file is too large to store.');
  }
}

/**
 * The page around the session: clock, timers and the events that mean "someone
 * is here". Injected so tests can drive time and focus.
 */
export interface SessionHost {
  now(): number;
  every(ms: number, fn: () => void): () => void;
  /** Keyboard, pointer or wheel input. */
  onInput(fn: () => void): () => void;
  /** The window gained focus or the tab became visible. */
  onFocus(fn: () => void): () => void;
}

const INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;

export const browserHost: SessionHost = {
  now: () => Date.now(),
  every(ms, fn) {
    const id = setInterval(fn, ms);
    return () => clearInterval(id);
  },
  onInput(fn) {
    for (const type of INPUT_EVENTS) window.addEventListener(type, fn, { passive: true });
    return () => {
      for (const type of INPUT_EVENTS) window.removeEventListener(type, fn);
    };
  },
  onFocus(fn) {
    const onVisible = () => {
      if (document.visibilityState === 'visible') fn();
    };
    window.addEventListener('focus', fn);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', fn);
      document.removeEventListener('visibilitychange', onVisible);
    };
  },
};

export interface SessionOptions {
  storage: ObjectStorage;
  cache: VaultCache;
  crypto: VaultCrypto;
  passkeys: Passkeys;
  /** The relying party passkey hints are kept for. */
  rpId: string;
  host: SessionHost;
  /** scrypt work factor for new recovery wraps. Tests lower it; never lower it in the app. */
  recoveryLogN?: number;
  /**
   * Whether the session locks itself after `autoLockMinutes` without input
   * (default true). The CLI agent in day mode passes false and keeps its own deadline.
   */
  idleLock?: boolean;
}

function encodeVault(vault: VaultDoc): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(vault));
}

/** The oldest format this build upgrades on read (`src/core/migrate.ts`). */
const OLDEST_FORMAT = 1;

/**
 * A shape check, not full validation: the document was encrypted to our own key,
 * so it's trusted. The check catches a newer format and gross corruption.
 */
function isVaultShape(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'format' in value &&
    typeof value.format === 'number' &&
    value.format >= OLDEST_FORMAT &&
    value.format <= VAULT_FORMAT &&
    'credentials' in value &&
    typeof value.credentials === 'object' &&
    'settings' in value &&
    typeof value.settings === 'object'
  );
}

/**
 * Parses a decrypted vault document and upgrades an older format to the current one.
 * Throws `VaultFormatError` for a newer format, so an older build never saves over
 * data it can't keep (see `VAULT_FORMAT`).
 */
export function decodeVault(bytes: Uint8Array): VaultDoc {
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (isVaultShape(value)) return upgradeVault(value);
  const format =
    typeof value === 'object' && value !== null && 'format' in value ? value.format : undefined;
  if (typeof format === 'number' && format > VAULT_FORMAT) throw new VaultFormatError();
  throw new Error('The vault couldn’t be read.');
}

function highestVersion(objects: ObjectInfo[]): number | undefined {
  let highest: number | undefined;
  for (const o of objects) {
    const v = vaultVersion(o.key);
    if (v !== undefined && (highest === undefined || v > highest)) highest = v;
  }
  return highest;
}

function slotIdOf(key: string): string {
  return key.slice(KEYS_PREFIX.length, -'.age'.length);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * The vault session (`types.ts`). Holds the vault identity and the decrypted
 * vault in memory only while unlocked. The newest vault ciphertext and the slot
 * files are kept in IndexedDB so a locked app can unlock offline. Saves and
 * refreshes run one at a time through a queue, so a refresh never swaps the
 * vault out from under a save.
 */
export class Session implements VaultSession {
  private snapshot: SessionSnapshot = { status: { kind: 'loading' }, sync: { kind: 'idle' } };
  private readonly listeners = new Set<() => void>();
  private readonly recoveryLogN: number;

  private identity: string | undefined;
  private recipient: string | undefined;
  /** The newest vault ciphertext seen, from the server or the cache. */
  private latest: { version: number; bytes: Uint8Array } | undefined;
  /** Unlock slot files by object name. */
  private slotFiles: Record<string, Uint8Array> = {};
  private online = true;

  private started: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private prompt: AbortController | undefined;
  /** Bumped by every cancel, so a cancel pressed before the prompt opens still counts. */
  private cancels = 0;
  private lastInput = 0;
  private stopWatching: (() => void)[] = [];

  constructor(private readonly options: SessionOptions) {
    this.recoveryLogN = options.recoveryLogN ?? RECOVERY_SCRYPT_LOG_N;
  }

  getSnapshot = (): SessionSnapshot => this.snapshot;

  /** Subscribing starts the session's first load. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    void this.start();
    return () => {
      this.listeners.delete(listener);
    };
  };

  private update(changes: Partial<SessionSnapshot>) {
    this.snapshot = { ...this.snapshot, ...changes };
    for (const listener of this.listeners) listener();
  }

  /** Reads what's stored. Idempotent; the first call does the work. */
  start(): Promise<void> {
    this.started ??= this.load();
    return this.started;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Resolves once the saves and refreshes queued so far have finished. */
  settled(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  private lockedStatus(): SessionSnapshot['status'] {
    return {
      kind: 'locked',
      passkeys: this.passkeySlotKeys().length,
      hasRecovery: RECOVERY_KEY in this.slotFiles,
    };
  }

  /** Passkey slot files: not the recovery slot, and not a CLI's Secure Enclave slot. */
  private passkeySlotKeys(): string[] {
    return Object.entries(this.slotFiles)
      .filter(([key, bytes]) => key !== RECOVERY_KEY && !isCliSlotFile(bytes))
      .map(([key]) => key);
  }

  /** Lists `vault/` and `keys/`, fetches new slot files and a newer vault. */
  private async pull(): Promise<void> {
    const { storage, cache } = this.options;
    const [vaults, keys] = await Promise.all([
      storage.list(VAULT_PREFIX),
      storage.list(KEYS_PREFIX),
    ]);
    const cachedSlots = await cache.getSlots();
    const slots = Object.fromEntries(
      await Promise.all(
        keys.map(
          async ({ key }) =>
            [key, this.slotFiles[key] ?? cachedSlots[key] ?? (await storage.get(key))] as const,
        ),
      ),
    );
    this.slotFiles = slots;
    await cache.putSlots(slots);
    const highest = highestVersion(vaults);
    if (highest !== undefined && (!this.latest || highest > this.latest.version)) {
      const cached = await cache.getVault();
      const bytes =
        cached?.version === highest ? cached.bytes : await storage.get(vaultKey(highest));
      this.latest = { version: highest, bytes };
      await cache.putVault(this.latest);
    }
    this.online = true;
  }

  /**
   * Shows the lock screen from the device's cache first (the encrypted vault and
   * slot files kept for offline use), so a returning visit never waits on the
   * network to paint; then checks the server. A first visit, with nothing cached,
   * waits for the server to know whether to show setup.
   */
  private async load(): Promise<void> {
    const { cache } = this.options;
    const [cachedVault, cachedSlots] = await Promise.all([cache.getVault(), cache.getSlots()]);
    if (cachedVault && this.snapshot.status.kind === 'loading') {
      this.latest = cachedVault;
      this.slotFiles = cachedSlots;
      this.update({ status: this.lockedStatus(), version: cachedVault.version });
    }
    try {
      await this.pull();
      this.update({
        status: this.latest ? this.lockedStatus() : { kind: 'empty' },
        version: this.latest?.version,
        sync: { kind: 'idle' },
      });
    } catch (error) {
      this.online = false;
      const cached = await this.options.cache.getVault();
      if (!cached) {
        this.update({
          status: {
            kind: 'unavailable',
            message: 'Can’t reach your vault. Check your connection.',
          },
        });
        return;
      }
      this.latest = cached;
      this.slotFiles = await this.options.cache.getSlots();
      this.update({
        status: this.lockedStatus(),
        version: cached.version,
        sync: this.failedSync(error),
      });
    }
  }

  private failedSync(error: unknown): SessionSnapshot['sync'] {
    return error instanceof OfflineError
      ? { kind: 'offline' }
      : { kind: 'error', message: errorMessage(error) };
  }

  private beginPrompt(): AbortController {
    this.prompt?.abort();
    const controller = new AbortController();
    this.prompt = controller;
    return controller;
  }

  private endPrompt(controller: AbortController) {
    if (this.prompt === controller) this.prompt = undefined;
  }

  cancelPasskey(): void {
    this.cancels++;
    this.prompt?.abort();
    this.prompt = undefined;
  }

  /**
   * Runs a passkey prompt. `cancelsAtStart` is `this.cancels` read when the calling
   * operation began: the UI shows Cancel as soon as it starts, before storage reads
   * finish and the prompt opens, so a cancel in that gap must stop it too.
   */
  private async withPrompt<T>(
    task: (signal: AbortSignal) => Promise<T>,
    cancelsAtStart: number,
  ): Promise<T> {
    if (this.cancels !== cancelsAtStart) throw new PasskeyCancelledError();
    const controller = this.beginPrompt();
    try {
      return await task(controller.signal);
    } finally {
      this.endPrompt(controller);
    }
  }

  private requireUnlocked(): { identity: string; recipient: string; vault: VaultDoc } {
    const { identity, recipient } = this;
    const { vault } = this.snapshot;
    if (identity === undefined || recipient === undefined || !vault) throw new LockedError();
    return { identity, recipient, vault };
  }

  private requireOnline() {
    if (!this.online) throw new EditsOfflineError();
  }

  async setup(passkeyLabel: string): Promise<SetupResult> {
    const cancelsAtStart = this.cancels;
    await this.start();
    if (this.snapshot.status.kind !== 'empty') throw new Error('A vault already exists.');
    this.requireOnline();
    const { storage, cache, crypto, passkeys, rpId } = this.options;
    const { identity, recipient } = await crypto.generateIdentity();
    const { ref, wrapped } = await this.withPrompt(async (signal) => {
      const created = await passkeys.create(passkeyLabel, signal);
      return { ref: created, wrapped: await passkeys.wrap(created, identity, signal) };
    }, cancelsAtStart);
    const recoveryKey = generateRecoveryKey();
    const recoveryWrap = await crypto.wrapWithPassphrase(recoveryKey, identity, this.recoveryLogN);
    const createdAt = new Date(this.options.host.now()).toISOString();
    const vault = emptyVault();
    vault.savedAt = createdAt;
    vault.slots = [
      { slotId: ref.slotId, type: 'passkey', label: passkeyLabel, createdAt },
      { slotId: RECOVERY_SLOT_ID, type: 'recovery', label: RECOVERY_SLOT_LABEL, createdAt },
    ];
    const vaultBytes = await crypto.encrypt(recipient, encodeVault(vault));

    // Order matters: a failure part way leaves either a stray passkey slot (setup
    // can simply run again) or a vault a passkey opens. Writing the recovery slot
    // last means it's never stranded without a vault, since it can't be deleted.
    await storage.put(slotKey(ref.slotId), wrapped);
    try {
      await storage.put(vaultKey(FIRST_VAULT_VERSION), vaultBytes);
    } catch (error) {
      await storage.delete(slotKey(ref.slotId)).catch(() => undefined);
      if (error instanceof ConflictError)
        throw new Error('A vault was just set up on another device.', { cause: error });
      throw error;
    }
    await storage.put(RECOVERY_KEY, recoveryWrap);

    this.slotFiles = { [slotKey(ref.slotId)]: wrapped, [RECOVERY_KEY]: recoveryWrap };
    this.latest = { version: FIRST_VAULT_VERSION, bytes: vaultBytes };
    await Promise.all([
      cache.putSlots(this.slotFiles),
      cache.putVault(this.latest),
      cache.putHint({ rpId, ...ref }),
    ]);
    this.becomeUnlocked(identity, recipient, vault, FIRST_VAULT_VERSION);
    return { recoveryKey };
  }

  async unlockWithPasskey(): Promise<void> {
    const cancelsAtStart = this.cancels;
    await this.start();
    const latest = this.requireLocked();
    const slots = new Map(
      this.passkeySlotKeys().map((key) => [slotIdOf(key), this.slotFiles[key] ?? new Uint8Array()]),
    );
    if (slots.size === 0) throw new Error('This vault has no passkeys. Use the recovery key.');
    const { passkeys, cache, rpId } = this.options;
    const known = await cache.getHints(rpId);
    const { secret, ref } = await this.withPrompt(
      (signal) => passkeys.unwrap(slots, known, signal),
      cancelsAtStart,
    );
    await cache.putHint({ rpId, ...ref });
    await this.open(secret, latest);
  }

  async unlockWithRecovery(recoveryKey: string): Promise<void> {
    await this.start();
    const latest = this.requireLocked();
    const passphrase = normalizeRecoveryKey(recoveryKey);
    const file = this.slotFiles[RECOVERY_KEY];
    if (passphrase === undefined || !file) throw new WrongRecoveryKeyError();
    let identity: string;
    try {
      identity = await this.options.crypto.unwrapWithPassphrase(passphrase, file);
    } catch (error) {
      throw new WrongRecoveryKeyError({ cause: error });
    }
    await this.open(identity, latest);
  }

  /**
   * Unlocks with a slot the caller opens itself: the CLI's Secure Enclave key
   * (`cli/enclave.ts`). `open` gets every slot file by slot id and returns the
   * vault identity.
   */
  async unlockWithSlot(
    open: (slots: ReadonlyMap<string, Uint8Array>) => Promise<string>,
  ): Promise<void> {
    await this.start();
    const latest = this.requireLocked();
    const slots = new Map(
      Object.entries(this.slotFiles).map(([key, bytes]) => [slotIdOf(key), bytes]),
    );
    await this.open(await open(slots), latest);
  }

  private requireLocked(): { version: number; bytes: Uint8Array } {
    if (this.snapshot.status.kind !== 'locked' || !this.latest) {
      throw new Error('There is no locked vault to open.');
    }
    return this.latest;
  }

  private async open(identity: string, latest: { version: number; bytes: Uint8Array }) {
    const { crypto } = this.options;
    const recipient = await crypto.recipientOf(identity);
    const vault = decodeVault(await crypto.decrypt(identity, latest.bytes));
    this.becomeUnlocked(identity, recipient, vault, latest.version);
    if (this.online) void this.refresh();
  }

  private becomeUnlocked(identity: string, recipient: string, vault: VaultDoc, version: number) {
    this.identity = identity;
    this.recipient = recipient;
    this.lastInput = this.options.host.now();
    this.update({
      status: { kind: 'unlocked' },
      vault,
      version,
      sync: this.online ? { kind: 'idle', savedAt: vault.savedAt } : this.snapshot.sync,
    });
    this.watch();
  }

  /**
   * While unlocked: refresh on focus and on an interval, and lock after
   * `autoLockMinutes` without input. A hidden tab gets no input, so the same
   * deadline covers "hidden that long"; focus or the tab showing again checks it
   * at once, since background timers may have been throttled.
   */
  private watch() {
    this.unwatch();
    const { host } = this.options;
    this.stopWatching = [
      host.onInput(() => {
        this.lastInput = host.now();
      }),
      host.onFocus(() => {
        if (this.checkIdle()) void this.refresh();
      }),
      host.every(IDLE_CHECK_INTERVAL_MS, () => this.checkIdle()),
      host.every(REFRESH_INTERVAL_MS, () => void this.refresh()),
    ];
  }

  private unwatch() {
    for (const stop of this.stopWatching) stop();
    this.stopWatching = [];
  }

  /** Locks when the idle deadline passed; returns whether still unlocked. */
  private checkIdle(): boolean {
    const vault = this.snapshot.vault;
    if (!vault) return false;
    if (this.options.idleLock === false) return true;
    const limit = vault.settings.autoLockMinutes * MS_PER_MINUTE;
    if (this.options.host.now() - this.lastInput >= limit) {
      this.lock();
      return false;
    }
    return true;
  }

  lock(): void {
    this.cancelPasskey();
    this.unwatch();
    this.identity = undefined;
    this.recipient = undefined;
    if (this.snapshot.status.kind !== 'unlocked') return;
    this.update({ status: this.lockedStatus(), vault: undefined });
  }

  save(change: (draft: VaultDoc) => void): Promise<void> {
    return this.enqueue(() => this.saveNow(change));
  }

  private async saveNow(change: (draft: VaultDoc) => void): Promise<void> {
    const { recipient, identity, vault } = this.requireUnlocked();
    this.requireOnline();
    const { storage, crypto, host } = this.options;
    const mine = structuredClone(vault);
    change(mine);
    mine.savedAt = new Date(host.now()).toISOString();
    this.update({ sync: { kind: 'saving' } });

    /**
     * Tries `base version + 1`. When another device took it, re-applies my
     * changes on their newest version and tries again, up to MAX_SAVE_ATTEMPTS.
     */
    const attempt = async (
      base: VaultDoc,
      baseVersion: number,
      doc: VaultDoc,
      tries: number,
    ): Promise<void> => {
      if (tries >= MAX_SAVE_ATTEMPTS) throw new SaveFailedError();
      const version = baseVersion + 1;
      const bytes = await crypto.encrypt(recipient, encodeVault(doc));
      try {
        await storage.put(vaultKey(version), bytes);
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
        const theirs = await this.fetchNewest(identity);
        return attempt(theirs.vault, theirs.version, rebase(base, doc, theirs.vault), tries + 1);
      }
      await this.commit(doc, version, bytes);
    };

    try {
      await attempt(vault, this.snapshot.version ?? 0, mine, 0);
    } catch (error) {
      if (error instanceof OfflineError) this.online = false;
      this.update({ sync: this.failedSync(error) });
      throw error;
    }
  }

  private async fetchNewest(identity: string) {
    const { storage, crypto, cache } = this.options;
    const version = highestVersion(await storage.list(VAULT_PREFIX));
    if (version === undefined) throw new Error('The vault is missing on the server.');
    const bytes = await storage.get(vaultKey(version));
    const vault = decodeVault(await crypto.decrypt(identity, bytes));
    this.latest = { version, bytes };
    await cache.putVault(this.latest);
    return { version, vault };
  }

  private async commit(vault: VaultDoc, version: number, bytes: Uint8Array) {
    this.latest = { version, bytes };
    await this.options.cache.putVault(this.latest);
    // A lock while the save was in flight must not bring the vault back.
    if (this.snapshot.status.kind !== 'unlocked') return;
    this.update({ vault, version, sync: { kind: 'idle', savedAt: vault.savedAt } });
  }

  refresh(): Promise<void> {
    if (this.snapshot.status.kind === 'unavailable') {
      this.started = this.load();
      return this.started;
    }
    return this.enqueue(() => this.refreshNow());
  }

  private async refreshNow(): Promise<void> {
    await this.start();
    try {
      await this.pull();
      const { status } = this.snapshot;
      const latest = this.latest;
      if (status.kind === 'unlocked' && this.identity !== undefined && latest) {
        const vault =
          latest.version === this.snapshot.version
            ? this.snapshot.vault
            : decodeVault(await this.options.crypto.decrypt(this.identity, latest.bytes));
        if (this.snapshot.status.kind !== 'unlocked') return;
        this.update({
          vault,
          version: latest.version,
          sync: { kind: 'idle', savedAt: vault?.savedAt },
        });
      } else if (status.kind !== 'unlocked') {
        this.update({
          status: latest ? this.lockedStatus() : { kind: 'empty' },
          version: latest?.version,
          sync: { kind: 'idle' },
        });
      }
    } catch (error) {
      if (error instanceof OfflineError) this.online = false;
      this.update({ sync: this.failedSync(error) });
    }
  }

  async putFile(bytes: Uint8Array): Promise<string> {
    const { recipient } = this.requireUnlocked();
    this.requireOnline();
    const id = newId();
    const encrypted = await this.options.crypto.encrypt(recipient, bytes);
    if (encrypted.length > MAX_OBJECT_BYTES) throw new FileTooLargeError();
    await this.options.storage.put(fileKey(id), encrypted);
    return id;
  }

  async readFile(id: string): Promise<Uint8Array> {
    const { identity } = this.requireUnlocked();
    const bytes = await this.options.storage.get(fileKey(id));
    return this.options.crypto.decrypt(identity, bytes);
  }

  async addPasskey(label: string): Promise<void> {
    const cancelsAtStart = this.cancels;
    const { identity } = this.requireUnlocked();
    this.requireOnline();
    const { passkeys, cache, rpId } = this.options;
    const { ref, wrapped } = await this.withPrompt(async (signal) => {
      const created = await passkeys.create(label, signal);
      return { ref: created, wrapped: await passkeys.wrap(created, identity, signal) };
    }, cancelsAtStart);
    await cache.putHint({ rpId, ...ref });
    await this.addSlot({ slotId: ref.slotId, type: 'passkey', label }, () =>
      Promise.resolve(wrapped),
    );
  }

  async addSlot(
    slot: { slotId: string; type: Exclude<SlotType, 'recovery'>; label: string },
    wrap: (identity: string) => Promise<Uint8Array>,
  ): Promise<void> {
    const { identity } = this.requireUnlocked();
    this.requireOnline();
    const { storage, cache, host } = this.options;
    const wrapped = await wrap(identity);
    const key = slotKey(slot.slotId);
    await storage.put(key, wrapped);
    this.slotFiles = { ...this.slotFiles, [key]: wrapped };
    await cache.putSlots(this.slotFiles);
    const createdAt = new Date(host.now()).toISOString();
    await this.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.slotId !== slot.slotId);
      draft.slots.push({ ...slot, createdAt });
    });
  }

  async removeSlot(slotId: string): Promise<void> {
    this.requireUnlocked();
    this.requireOnline();
    const key = slotKey(slotId);
    const passkeys = this.passkeySlotKeys();
    if (passkeys.includes(key) && passkeys.length === 1) throw new LastPasskeyError();
    const { storage, cache } = this.options;
    if (key in this.slotFiles) {
      await storage.delete(key);
      const { [key]: _removed, ...rest } = this.slotFiles;
      this.slotFiles = rest;
      await cache.putSlots(this.slotFiles);
    }
    await cache.removeHint(slotId);
    await this.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.slotId !== slotId);
    });
  }

  async exportBackup(): Promise<Blob> {
    return new Blob([await backupTar(this.options.storage)], { type: 'application/x-tar' });
  }
}

/**
 * The encrypted backup: every stored object as is, in one tar (Settings' Export and
 * `keys backup`). Ciphertext only, so it needs no unlock.
 */
export async function backupTar(storage: ObjectStorage): Promise<Uint8Array<ArrayBuffer>> {
  const objects = await storage.list('');
  const entries = await Promise.all(
    objects.map(async (object) => ({
      name: object.key,
      bytes: await storage.get(object.key),
      modified: new Date(object.uploaded),
    })),
  );
  return tar(entries);
}
