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
import { CryptoStoppedError, type VaultCrypto } from './crypto';
import { PasskeyCancelledError, type Passkeys } from './passkeys';
import { generateRecoveryKey, normalizeRecoveryKey } from './recovery';
import { SeenMemory, sha256Hex, type WentBack, wentBack } from './seen';
import { isCliSlotFile } from './slots';
import {
  ConflictError,
  type HintStore,
  type ObjectStorage,
  OfflineError,
  type SeenStore,
} from './storage';
import { tar } from './tar';
import type {
  CopyInfo,
  OpenQuestion,
  ReadOnly,
  SessionSnapshot,
  SetupResult,
  VaultSession,
} from './types';

/** Save attempts (the first plus retries after conflicts) before giving up. */
export const MAX_SAVE_ATTEMPTS = 5;
/** How often an unlocked session checks the server for a newer version. */
export const REFRESH_INTERVAL_MS = 60_000;
/** How often the auto-lock deadline is checked. */
export const IDLE_CHECK_INTERVAL_MS = 15_000;
/** How many copies below a damaged newest one are tried, newest first. */
export const MAX_LOOK_BACK = 20;
/** How long a question before opening may wait for an answer, with the vault key in memory. */
export const QUESTION_TIMEOUT_MS = 5 * 60_000;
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

/** A stored copy was fetched whole, and doesn't decrypt or doesn't hold a vault. */
class UnreadableCopyError extends Error {
  override name = 'UnreadableCopyError';
  constructor(options?: ErrorOptions) {
    super('That copy of the vault can’t be opened.', options);
  }
}

/** The server's newest copy is damaged. `older` is the newest one that opens, when looked for. */
export class DamagedVaultError extends Error {
  override name = 'DamagedVaultError';
  constructor(
    readonly damaged: CopyInfo,
    readonly older?: CopyInfo,
  ) {
    super(`The newest copy of your vault (${damaged.version}) can’t be opened.`);
  }
}

/** The server's newest copy is not the one this device saw, or a newer one. */
export class WentBackError extends Error {
  override name = 'WentBackError';
  constructor(
    readonly change: WentBack,
    readonly seen: number,
    readonly server: CopyInfo,
  ) {
    super(
      change === 'older'
        ? `The server went back to copy ${server.version}. This device has seen copy ${seen}.`
        : `The server changed copy ${server.version} since this device saw it.`,
    );
  }
}

/** The open vault can only be read (`SessionSnapshot.readOnly`). */
export class ReadOnlyError extends Error {
  override name = 'ReadOnlyError';
  constructor() {
    super('Keys is read only right now. Nothing was saved.');
  }
}

/** `makeNewest` found another newest copy than the damaged one the person was told about. */
export class NewestChangedError extends Error {
  override name = 'NewestChangedError';
  constructor() {
    super('The newest copy just changed on the server. Nothing was saved.');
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
  /** Passkey hints kept on this device. The CLI has none. */
  hints?: HintStore;
  /** The newest copy this device has seen. Without it, only this session remembers. */
  seen?: SeenStore;
  /**
   * Whether to look for an older copy when the newest is damaged (default true). The CLI
   * passes false: it never opens anything but the newest.
   */
  lookBack?: boolean;
  crypto: VaultCrypto;
  passkeys: Passkeys;
  /** The relying party passkey hints are kept for. */
  rpId: string;
  host: SessionHost;
  /** scrypt work factor for new recovery wraps. Tests lower it; never lower it in the app. */
  recoveryLogN?: number;
  /**
   * Whether the session locks itself after `autoLockMinutes` without input
   * (default true). The CLI agent passes false in day and manual mode, and decides itself when to lock.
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

/** A stored copy as the listing gives it. */
interface ListedCopy {
  version: number;
  size: number;
  uploaded: string;
}

/** Every stored copy of the vault, newest first. */
function listedCopies(objects: ObjectInfo[]): ListedCopy[] {
  return objects
    .flatMap(({ key, size, uploaded }) => {
      const version = vaultVersion(key);
      return version === undefined ? [] : [{ version, size, uploaded }];
    })
    .toSorted((a, b) => b.version - a.version);
}

/** A copy's encrypted bytes. `uploaded` is unset for one this session saved itself. */
interface StoredCopy {
  version: number;
  bytes: Uint8Array;
  sha256: string;
  uploaded?: string;
}

/**
 * One stored copy's encrypted bytes. A download that isn't the listed size was cut short
 * or answered by something else on the way, which says nothing about the stored copy.
 */
async function fetchCopy(
  storage: ObjectStorage,
  { version, size, uploaded }: ListedCopy,
): Promise<StoredCopy & { uploaded: string }> {
  const bytes = await storage.get(vaultKey(version));
  if (bytes.length !== size) throw new OfflineError('The vault didn’t download whole. Try again.');
  return { version, bytes, uploaded, sha256: await sha256Hex(bytes) };
}

/** The server's newest copy, still encrypted; undefined when there is no vault. */
export async function newestCopy(storage: ObjectStorage) {
  const [first] = listedCopies(await storage.list(VAULT_PREFIX));
  return first && fetchCopy(storage, first);
}

/** A copy that opened. */
interface OpenedCopy {
  version: number;
  sha256: string;
  vault: VaultDoc;
}

interface VaultKeys {
  identity: string;
  recipient: string;
}

/** What `pull` found: the newest copy, and how it disagrees with what this device saw. */
interface Pulled {
  newest: StoredCopy | undefined;
  /** The copies below the newest, newest first. */
  below: ListedCopy[];
  back: WentBackError | undefined;
}

function copyInfo({ version, vault }: OpenedCopy): CopyInfo {
  return { version, savedAt: vault.savedAt };
}

function slotIdOf(key: string): string {
  return key.slice(KEYS_PREFIX.length, -'.age'.length);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.';
}

/**
 * The vault session (`types.ts`). Holds the vault identity and the decrypted
 * vault in memory only while unlocked, and keeps no copy of it on the device:
 * loading and unlocking need the server. Saves and refreshes run one at a time
 * through a queue, so a refresh never swaps the vault out from under a save.
 */
export class Session implements VaultSession {
  private snapshot: SessionSnapshot = { status: { kind: 'loading' }, sync: { kind: 'idle' } };
  private readonly listeners = new Set<() => void>();
  private readonly recoveryLogN: number;

  private readonly seen: SeenMemory;

  private identity: string | undefined;
  private recipient: string | undefined;
  /** The server's newest vault ciphertext, in memory only. */
  private latest: StoredCopy | undefined;
  /** The SHA-256 of the copy on screen while unlocked. */
  private shown: string | undefined;
  /** The SHA-256 of the damaged newest copy already looked behind, so a refresh doesn't look again. */
  private lookedBehind: string | undefined;
  /** The vault key and what it opened so far, while a question waits for its answer. */
  private pending:
    | {
        keys: VaultKeys;
        question: OpenQuestion;
        /** The server's newest copy the question is about. */
        newest: StoredCopy;
        older?: OpenedCopy;
      }
    | undefined;
  /** Unlock slot files by object name. */
  private slotFiles: Record<string, Uint8Array> = {};

  private started: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private prompt: AbortController | undefined;
  /** Bumped by every cancel, so a cancel pressed before the prompt opens still counts. */
  private cancels = 0;
  private lastInput = 0;
  private stopWatching: (() => void)[] = [];

  constructor(private readonly options: SessionOptions) {
    this.recoveryLogN = options.recoveryLogN ?? RECOVERY_SCRYPT_LOG_N;
    this.seen = new SeenMemory(options.seen);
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
      ...(this.pending ? { question: this.pending.question } : {}),
    };
  }

  /** Passkey slot files: not the recovery slot, and not a CLI's Secure Enclave slot. */
  private passkeySlotKeys(): string[] {
    return Object.entries(this.slotFiles)
      .filter(([key, bytes]) => key !== RECOVERY_KEY && !isCliSlotFile(bytes))
      .map(([key]) => key);
  }

  /**
   * Lists `vault/` and `keys/`, fetches new slot files and the newest vault when it isn't
   * the one in memory, and compares it with what this device has seen. What was seen is
   * read before the listing: another tab may save and remember a newer copy in between.
   */
  private async pull(): Promise<Pulled> {
    const { storage } = this.options;
    const seen = await this.seen.get();
    const [vaults, keys] = await Promise.all([
      storage.list(VAULT_PREFIX),
      storage.list(KEYS_PREFIX),
    ]);
    this.slotFiles = Object.fromEntries(
      await Promise.all(
        keys.map(
          async ({ key }) => [key, this.slotFiles[key] ?? (await storage.get(key))] as const,
        ),
      ),
    );
    const [first, ...below] = listedCopies(vaults);
    if (!first) {
      if (this.latest) throw new Error('The vault is missing on the server.');
      return { newest: undefined, below, back: undefined };
    }
    const kept = this.latest;
    const newest =
      kept?.version === first.version && kept.uploaded === first.uploaded
        ? kept
        : await fetchCopy(storage, first);
    this.latest = newest;
    const change = wentBack(newest, seen);
    const back =
      change && seen
        ? new WentBackError(change, seen.version, {
            version: first.version,
            savedAt: first.uploaded,
          })
        : undefined;
    return { newest, below, back };
  }

  /**
   * Decrypts and parses one copy. Throws `UnreadableCopyError` only when the bytes
   * themselves are at fault; a newer format throws `VaultFormatError`.
   */
  private async readCopy(identity: string, copy: StoredCopy): Promise<OpenedCopy> {
    let plain: Uint8Array;
    try {
      plain = await this.options.crypto.decrypt(identity, copy.bytes);
    } catch (cause) {
      if (cause instanceof CryptoStoppedError) throw cause;
      throw new UnreadableCopyError({ cause });
    }
    try {
      return { version: copy.version, sha256: copy.sha256, vault: decodeVault(plain) };
    } catch (cause) {
      if (cause instanceof VaultFormatError) throw cause;
      throw new UnreadableCopyError({ cause });
    }
  }

  /**
   * The newest of `copies` (newest first) that opens, trying at most `MAX_LOOK_BACK`, one
   * at a time. One in a newer format stops the search: this build must not pass over it.
   */
  private async findOlder(
    identity: string,
    copies: ListedCopy[],
  ): Promise<{ opened?: OpenedCopy; tried: number }> {
    if (this.options.lookBack === false) return { tried: 0 };
    let tried = 0;
    for (const copy of copies.slice(0, MAX_LOOK_BACK)) {
      tried++;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, and most vaults stop at the first
        return {
          opened: await this.readCopy(identity, await fetchCopy(this.options.storage, copy)),
          tried,
        };
      } catch (error) {
        if (!(error instanceof UnreadableCopyError)) throw error;
      }
    }
    return { tried };
  }

  private async load(): Promise<void> {
    try {
      await this.pull();
      this.update({
        status: this.latest ? this.lockedStatus() : { kind: 'empty' },
        version: this.latest?.version,
        sync: { kind: 'idle' },
      });
    } catch {
      this.update({
        status: { kind: 'unavailable', message: 'Check your connection, then try again.' },
      });
    }
  }

  private failedSync(error: unknown): SessionSnapshot['sync'] {
    return { kind: 'error', message: errorMessage(error) };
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

  async setup(passkeyLabel: string): Promise<SetupResult> {
    const cancelsAtStart = this.cancels;
    await this.start();
    if (this.snapshot.status.kind !== 'empty') throw new Error('A vault already exists.');
    const { storage, hints, crypto, passkeys, rpId } = this.options;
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
    const sha256 = await sha256Hex(vaultBytes);
    this.latest = { version: FIRST_VAULT_VERSION, bytes: vaultBytes, sha256 };
    await this.seen.reset(this.latest);
    await hints?.putHint({ rpId, ...ref });
    this.becomeUnlocked({ identity, recipient }, { version: FIRST_VAULT_VERSION, sha256, vault });
    return { recoveryKey };
  }

  async unlockWithPasskey(): Promise<void> {
    const cancelsAtStart = this.cancels;
    await this.start();
    this.requireLocked();
    const slots = new Map(
      this.passkeySlotKeys().map((key) => [slotIdOf(key), this.slotFiles[key] ?? new Uint8Array()]),
    );
    if (slots.size === 0) throw new Error('This vault has no passkeys. Use the recovery key.');
    const { passkeys, hints, rpId } = this.options;
    const known = (await hints?.getHints(rpId)) ?? [];
    const { secret, ref } = await this.withPrompt(
      (signal) => passkeys.unwrap(slots, known, signal),
      cancelsAtStart,
    );
    await hints?.putHint({ rpId, ...ref });
    await this.open(secret);
  }

  async unlockWithRecovery(recoveryKey: string): Promise<void> {
    await this.start();
    this.requireLocked();
    const passphrase = normalizeRecoveryKey(recoveryKey);
    const file = this.slotFiles[RECOVERY_KEY];
    if (passphrase === undefined || !file) throw new WrongRecoveryKeyError();
    let identity: string;
    try {
      identity = await this.options.crypto.unwrapWithPassphrase(passphrase, file);
    } catch (error) {
      throw new WrongRecoveryKeyError({ cause: error });
    }
    await this.open(identity);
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
    this.requireLocked();
    const slots = new Map(
      Object.entries(this.slotFiles).map(([key, bytes]) => [slotIdOf(key), bytes]),
    );
    await this.open(await open(slots));
  }

  private requireLocked(): void {
    if (this.snapshot.status.kind === 'unavailable') throw new OfflineError();
    if (this.snapshot.status.kind !== 'locked') {
      throw new Error('There is no locked vault to open.');
    }
  }

  private async open(identity: string) {
    await this.openWith({ identity, recipient: await this.options.crypto.recipientOf(identity) });
  }

  /**
   * Fetches the newest vault, so opening it needs the server, then decrypts it. When it
   * isn't what this device saw, or is damaged, asks first (`question`) and throws.
   */
  private async openWith(keys: VaultKeys) {
    const { newest, below, back } = await this.enqueue(() => this.pull());
    this.requireLocked();
    if (!newest) throw new Error('There is no locked vault to open.');
    if (back) {
      const { change, seen, server } = back;
      this.ask({ keys, newest, question: { kind: 'went-back', change, seen, server } });
      throw back;
    }
    await this.seen.raise(newest);
    let opened: OpenedCopy;
    try {
      opened = await this.readCopy(keys.identity, newest);
    } catch (error) {
      if (!(error instanceof UnreadableCopyError)) throw error;
      const damaged = { version: newest.version, savedAt: newest.uploaded ?? '' };
      const { opened: older, tried } = await this.findOlder(keys.identity, below);
      const info = older && copyInfo(older);
      this.requireLocked();
      this.ask({
        keys,
        newest,
        question: { kind: 'damaged', damaged, tried, ...(info ? { older: info } : {}) },
        ...(older ? { older } : {}),
      });
      throw new DamagedVaultError(damaged, info);
    }
    this.requireLocked();
    this.becomeUnlocked(keys, opened);
  }

  /** Holds the vault key while the person decides, for at most `QUESTION_TIMEOUT_MS`. */
  private ask(pending: NonNullable<Session['pending']>) {
    this.unwatch();
    this.pending = pending;
    this.update({ status: this.lockedStatus() });
    const { host } = this.options;
    const deadline = host.now() + QUESTION_TIMEOUT_MS;
    const check = () => {
      if (host.now() >= deadline) this.cancelOpening();
    };
    this.stopWatching = [host.every(IDLE_CHECK_INTERVAL_MS, check), host.onFocus(check)];
  }

  async openAnyway(): Promise<void> {
    const { pending } = this;
    if (!pending) throw new Error('There is no question to answer.');
    const { keys, question, newest, older } = pending;
    if (question.kind === 'damaged') {
      if (!older) throw new DamagedVaultError(question.damaged);
      this.lookedBehind = newest.sha256;
      this.becomeUnlocked(keys, older, {
        reason: 'damaged',
        damaged: question.damaged,
        shown: copyInfo(older),
      });
      return;
    }
    await this.seen.reset(newest);
    try {
      await this.openWith(keys);
    } catch (error) {
      // Opening may have asked the next question; anything else ends this one.
      if (this.pending === pending) this.cancelOpening();
      throw error;
    }
  }

  cancelOpening(): void {
    if (!this.pending) return;
    this.pending = undefined;
    this.unwatch();
    if (this.snapshot.status.kind === 'locked') this.update({ status: this.lockedStatus() });
  }

  private becomeUnlocked(keys: VaultKeys, opened: OpenedCopy, readOnly?: ReadOnly) {
    this.pending = undefined;
    this.identity = keys.identity;
    this.recipient = keys.recipient;
    this.lastInput = this.options.host.now();
    this.show(opened, readOnly, { status: { kind: 'unlocked' } });
    this.watch();
  }

  /** Puts a copy on screen, for changing unless `readOnly` says why not. */
  private show(
    { version, sha256, vault }: OpenedCopy,
    readOnly?: ReadOnly,
    changes: Partial<SessionSnapshot> = {},
  ) {
    this.shown = sha256;
    this.update({
      ...changes,
      vault,
      version,
      readOnly,
      sync: { kind: 'idle', savedAt: vault.savedAt },
    });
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
    this.cancelOpening();
    this.unwatch();
    this.identity = undefined;
    this.recipient = undefined;
    this.shown = undefined;
    if (this.snapshot.status.kind !== 'unlocked') return;
    this.update({ status: this.lockedStatus(), vault: undefined, readOnly: undefined });
  }

  /** The unlocked vault, for a change. Throws `ReadOnlyError` while it can only be read. */
  private requireWritable() {
    const unlocked = this.requireUnlocked();
    if (this.snapshot.readOnly) throw new ReadOnlyError();
    return unlocked;
  }

  save(change: (draft: VaultDoc) => void): Promise<void> {
    return this.enqueue(() => this.saveNow(change));
  }

  private async saveNow(change: (draft: VaultDoc) => void): Promise<void> {
    const { recipient, identity, vault } = this.requireWritable();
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
      this.update({ sync: this.failedSync(error) });
      // The server's newest copy isn't one to save on: turn read only and say why.
      if (error instanceof DamagedVaultError || error instanceof WentBackError) {
        await this.refreshNow();
      }
      throw error;
    }
  }

  /** The server's newest copy, for a save that lost the race. Never an older one. */
  private async fetchNewest(identity: string): Promise<OpenedCopy> {
    const { newest, back } = await this.pull();
    if (!newest) throw new Error('The vault is missing on the server.');
    if (back) throw back;
    try {
      return await this.readCopy(identity, newest);
    } catch (error) {
      if (!(error instanceof UnreadableCopyError)) throw error;
      throw new DamagedVaultError({ version: newest.version, savedAt: newest.uploaded ?? '' });
    }
  }

  private async commit(vault: VaultDoc, version: number, bytes: Uint8Array) {
    const sha256 = await sha256Hex(bytes);
    this.latest = { version, bytes, sha256 };
    await this.seen.raise(this.latest);
    // A lock while the save was in flight must not bring the vault back.
    if (this.snapshot.status.kind !== 'unlocked') return;
    this.show({ version, sha256, vault });
  }

  makeNewest(): Promise<void> {
    return this.enqueue(() => this.makeNewestNow());
  }

  private async makeNewestNow(): Promise<void> {
    const { recipient, vault } = this.requireUnlocked();
    const { readOnly } = this.snapshot;
    if (readOnly?.reason !== 'damaged') throw new NewestChangedError();
    const { storage, crypto, host } = this.options;
    this.update({ sync: { kind: 'saving' } });
    try {
      const { newest, back } = await this.pull();
      // Only on top of the damaged copy the person was told about.
      if (back || newest?.sha256 !== this.lookedBehind) throw new NewestChangedError();
      const doc = { ...structuredClone(vault), savedAt: new Date(host.now()).toISOString() };
      const version = readOnly.damaged.version + 1;
      const bytes = await crypto.encrypt(recipient, encodeVault(doc));
      await storage.put(vaultKey(version), bytes).catch((error: unknown) => {
        throw error instanceof ConflictError ? new NewestChangedError() : error;
      });
      await this.commit(doc, version, bytes);
    } catch (error) {
      if (error instanceof NewestChangedError) await this.refreshNow();
      else this.update({ sync: this.failedSync(error) });
      throw error;
    }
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
      const { newest, below, back } = await this.pull();
      if (this.identity !== undefined && newest) {
        await this.refreshOpen(this.identity, newest, below, back);
      } else if (this.snapshot.status.kind !== 'unlocked') {
        this.update({
          status: newest ? this.lockedStatus() : { kind: 'empty' },
          version: newest?.version,
          sync: { kind: 'idle' },
        });
      }
    } catch (error) {
      this.update({ sync: this.failedSync(error) });
    }
  }

  /**
   * Brings the open vault up to date. When the server went back, or its newest copy is
   * damaged, the vault on screen stays and turns read only.
   */
  private async refreshOpen(
    identity: string,
    newest: StoredCopy,
    below: ListedCopy[],
    back: WentBackError | undefined,
  ): Promise<void> {
    const { vault, version, readOnly } = this.snapshot;
    if (!vault || version === undefined || this.shown === undefined) return;
    const open: OpenedCopy = { version, sha256: this.shown, vault };
    if (back) {
      const { change, seen, server } = back;
      this.show(open, { reason: 'went-back', change, seen, server, shown: copyInfo(open) });
      return;
    }
    await this.seen.raise(newest);
    if (newest.sha256 === open.sha256) {
      this.showIfUnlocked(open);
      return;
    }
    if (readOnly?.reason === 'damaged' && newest.sha256 === this.lookedBehind) {
      this.showIfUnlocked(open, readOnly);
      return;
    }
    try {
      this.showIfUnlocked(await this.readCopy(identity, newest));
    } catch (error) {
      if (!(error instanceof UnreadableCopyError)) throw error;
      // Another device may have saved good copies between the one on screen and the damaged one.
      const between = below.filter((copy) => copy.version > open.version);
      const found = await this.findOlder(identity, between);
      const kept = found.opened ?? open;
      this.lookedBehind = newest.sha256;
      this.showIfUnlocked(kept, {
        reason: 'damaged',
        damaged: { version: newest.version, savedAt: newest.uploaded ?? '' },
        shown: copyInfo(kept),
      });
    }
  }

  /** `show`, unless the vault was locked while the copy was being read. */
  private showIfUnlocked(copy: OpenedCopy, readOnly?: ReadOnly) {
    if (this.snapshot.status.kind === 'unlocked') this.show(copy, readOnly);
  }

  async putFile(bytes: Uint8Array): Promise<string> {
    const { recipient } = this.requireWritable();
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
    const { identity } = this.requireWritable();
    const { passkeys, hints, rpId } = this.options;
    const { ref, wrapped } = await this.withPrompt(async (signal) => {
      const created = await passkeys.create(label, signal);
      return { ref: created, wrapped: await passkeys.wrap(created, identity, signal) };
    }, cancelsAtStart);
    await hints?.putHint({ rpId, ...ref });
    await this.addSlot({ slotId: ref.slotId, type: 'passkey', label }, () =>
      Promise.resolve(wrapped),
    );
  }

  async addSlot(
    slot: { slotId: string; type: Exclude<SlotType, 'recovery'>; label: string },
    wrap: (identity: string) => Promise<Uint8Array>,
  ): Promise<void> {
    const { identity } = this.requireWritable();
    const { storage, host } = this.options;
    const wrapped = await wrap(identity);
    const key = slotKey(slot.slotId);
    await storage.put(key, wrapped);
    this.slotFiles = { ...this.slotFiles, [key]: wrapped };
    const createdAt = new Date(host.now()).toISOString();
    await this.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.slotId !== slot.slotId);
      draft.slots.push({ ...slot, createdAt });
    });
  }

  async removeSlot(slotId: string): Promise<void> {
    this.requireWritable();
    const key = slotKey(slotId);
    const passkeys = this.passkeySlotKeys();
    if (passkeys.includes(key) && passkeys.length === 1) throw new LastPasskeyError();
    const { storage, hints } = this.options;
    if (key in this.slotFiles) {
      await storage.delete(key);
      const { [key]: _removed, ...rest } = this.slotFiles;
      this.slotFiles = rest;
    }
    await hints?.removeHint(slotId);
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
