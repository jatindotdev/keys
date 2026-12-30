import { rebase } from '@/core/merge';
import { upgradeVault } from '@/core/migrate';
import { emptyVault, newId, type SlotType, VAULT_FORMAT, type VaultDoc } from '@/core/model';

import {
  fileKey,
  FIRST_VAULT_VERSION,
  isDeletableKey,
  KEYS_PREFIX,
  MAX_OBJECT_BYTES,
  type ObjectInfo,
  RECOVERY_KEY,
  slotKey,
  VAULT_PREFIX,
  vaultKey,
  vaultVersion,
  WAITING_RECOVERY_PREFIX,
  waitingRecoveryKey,
} from '../../shared/objects';
import { sha256Hex } from '../../shared/sha256';
import { DamagedFileError, RECOVERY_SCRYPT_LOG_N } from './age-ops';
import { CryptoStoppedError, type VaultCrypto } from './crypto';
import { PasskeyCancelledError, type Passkeys, WrongPasskeyError } from './passkeys';
import { generateRecoveryKey, normalizeRecoveryKey } from './recovery';
import { SeenMemory, type WentBack, wentBack } from './seen';
import { isCliSlotFile } from './slots';
import {
  ApiRequestError,
  ConflictError,
  type HintStore,
  type ObjectStorage,
  OfflineError,
  type SeenCopy,
  type SeenStore,
} from './storage';
import { tar } from './tar';
import type {
  CopyInfo,
  OpenQuestion,
  ReadOnly,
  FirstRecoveryOutcome,
  RecoveryInfo,
  RecoveryOutcome,
  SessionSnapshot,
  SetupResult,
  UnknownSlot,
  VaultSession,
} from './types';

/** Save attempts (the first plus retries after conflicts) before giving up. */
export const MAX_SAVE_ATTEMPTS = 5;
/** How often an unlocked session checks the server for a newer version. */
export const REFRESH_INTERVAL_MS = 60_000;
/** How often the auto-lock deadline is checked. */
export const IDLE_CHECK_INTERVAL_MS = 15_000;
/** How many copies below a damaged newest one are tried at a time, newest first. */
export const MAX_LOOK_BACK = 20;
/** How long a question before opening may wait for an answer, with the vault key in memory. */
export const QUESTION_TIMEOUT_MS = 5 * 60_000;
const MS_PER_MINUTE = 60_000;
/**
 * How old an unlisted slot file is before it counts as unknown: adding one stores the file
 * first and lists it a moment later, which another device can see in between.
 */
export const UNKNOWN_SLOT_AGE_MS = 5 * MS_PER_MINUTE;
const HTTP_BAD_REQUEST = 400;
const HTTP_SERVER_ERROR = 500;
const RECOVERY_SLOT_ID = 'recovery';
const RECOVERY_SLOT_LABEL = 'Recovery key';
/** Tries of each write in setup, and the wait before the second one. It doubles each time. */
const SETUP_TRIES = 4;
export const SETUP_RETRY_MS = 500;
const NO_RECOVERY_FILE = 'The recovery key’s file is missing on the server.';
/**
 * How long a swap of the recovery wrap may still take once the new wrap it had found is
 * removed: longer than the one write it has left (`swapRecovery` in `worker/app.ts`).
 */
export const SWAP_SETTLE_MS = 2000;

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

/** What was typed isn't the new recovery key. */
export class NotNewRecoveryKeyError extends Error {
  override name = 'NotNewRecoveryKeyError';
  constructor() {
    super('That isn’t the new key. Check it and try again.');
  }
}

/** Setup made the vault and opened it, but couldn't make sure of its recovery key. */
export class NoRecoveryKeyError extends Error {
  override name = 'NoRecoveryKeyError';
  constructor() {
    super('Your vault is open, but it has no recovery key you can use yet.');
  }
}

/** Changing the recovery key asks for a passkey, and the vault has none. */
export class NoPasskeyError extends Error {
  override name = 'NoPasskeyError';
  constructor() {
    super('Add a passkey first, then try again.');
  }
}

/** The vault was saved by a newer build of Keys. */
export class VaultFormatError extends Error {
  override name = 'VaultFormatError';
  constructor() {
    super('This vault was saved by a newer version of Keys. Reload to update.');
  }
}

/** A decrypted document that isn't JSON or doesn't hold a vault. */
class BrokenVaultError extends Error {
  override name = 'BrokenVaultError';
  constructor(options?: ErrorOptions) {
    super('The vault couldn’t be read.', options);
  }
}

/** A stored copy was fetched whole, and doesn't decrypt or doesn't hold a vault. */
class UnreadableCopyError extends Error {
  override name = 'UnreadableCopyError';
  constructor(
    readonly copy: StoredCopy,
    options?: ErrorOptions,
  ) {
    super('That copy of the vault can’t be opened.', options);
  }
}

/** Reading a copy failed in a way that says nothing about its bytes, such as no memory left. */
export class OpenFailedError extends Error {
  override name = 'OpenFailedError';
  constructor(options?: ErrorOptions) {
    super('Keys couldn’t open your vault this time. Try again.', options);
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

/** `removeSlot` on an unknown slot that the vault lists by now. */
export class SlotListedError extends Error {
  override name = 'SlotListedError';
  constructor() {
    super('Another device just added this one. Nothing was removed.');
  }
}

/** `makeNewest` found another newest copy than the damaged one the person was told about. */
export class NewestChangedError extends Error {
  override name = 'NewestChangedError';
  constructor() {
    super('The newest copy just changed on the server. Nothing was saved.');
  }
}

/** `makeNewest` with newer copies than the open one not tried yet. */
export class UntriedCopiesError extends Error {
  override name = 'UntriedCopiesError';
  constructor() {
    super('Some newer copies weren’t tried yet. Try them first.');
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
  /** `SWAP_SETTLE_MS`. Tests lower it. */
  swapSettleMs?: number;
  /** `SETUP_RETRY_MS`. Tests lower it. */
  setupRetryMs?: number;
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
    value.credentials !== null &&
    !Array.isArray(value.credentials) &&
    'settings' in value &&
    typeof value.settings === 'object' &&
    value.settings !== null
  );
}

/**
 * Parses a decrypted vault document and upgrades an older format to the current one.
 * Throws `VaultFormatError` for a newer format, so an older build never saves over
 * data it can't keep (see `VAULT_FORMAT`), and `BrokenVaultError` for anything that isn't
 * a vault.
 */
export function decodeVault(bytes: Uint8Array): VaultDoc {
  const text = new TextDecoder().decode(bytes);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (cause) {
    throw cause instanceof SyntaxError ? new BrokenVaultError({ cause }) : cause;
  }
  if (isVaultShape(value)) return upgradeVault(value);
  const format =
    typeof value === 'object' && value !== null && 'format' in value ? value.format : undefined;
  if (typeof format === 'number' && format > VAULT_FORMAT) throw new VaultFormatError();
  throw new BrokenVaultError();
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

/** One stored object, whatever its number: a copy written again has another time. */
function copyId({ version, size, uploaded }: ListedCopy): string {
  return `${version} ${size} ${uploaded}`;
}

/**
 * A copy's encrypted bytes. `uploaded` is unset for one this session saved itself when the
 * server didn't say.
 */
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

type CopyMark = Pick<StoredCopy, 'version' | 'sha256'>;

function isSameCopy(a: CopyMark, b: CopyMark | undefined): boolean {
  return a.version === b?.version && a.sha256 === b.sha256;
}

/** What looking behind a damaged copy found, and how many copies it tried and left. */
interface Search {
  opened?: OpenedCopy;
  tried: number;
  untried: number;
}

/** An unlock slot file, and when the server stored it. */
interface SlotFile {
  bytes: Uint8Array;
  uploaded: string;
}

/** The recovery wraps a replacement is about. No secrets, so it may outlive a lock. */
interface RecoveryWraps {
  /** The wrap in place when it started: only that one is replaced. Unset for a first key. */
  old?: Uint8Array;
  /** The new wraps: one, unless several were left waiting. */
  fresh: Uint8Array[];
  /** Whether the server surely had a new one, so one that's gone was undone or put in place. */
  isStored: boolean;
}

/**
 * A replacement of the recovery key under way. `newKey` is unset when it goes on with one
 * stored earlier, which only the person has.
 */
interface RecoveryReplacement {
  newKey?: string;
  wraps: RecoveryWraps;
  /** The wrap made for `newKey`. Kept so trying again uses the same one. */
  made?: RecoveryWrap;
  /** For a first key: the wraps that were waiting then, which it makes useless. */
  waiting?: string[];
}

interface RecoveryWrap {
  key: string;
  bytes: Uint8Array;
}

/** A recovery key as typed, and the wrap it was just seen to open, if any. */
interface TypedRecoveryKey {
  key: string;
  identity: string;
  opened?: Uint8Array;
}

/** What typage says when a passphrase isn't the file's. Any other failure proves nothing. */
const WRONG_PASSPHRASE = 'no identity matched';

/** Failures of a save that surely wrote nothing. Others may have lost only the answer. */
function wroteNothing(error: unknown): boolean {
  return (
    error instanceof DamagedVaultError ||
    error instanceof WentBackError ||
    error instanceof ReadOnlyError ||
    error instanceof SaveFailedError ||
    error instanceof LockedError
  );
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

/** What the server has: the newest copy, and how it disagrees with what this device saw. */
interface Pulled {
  newest: (StoredCopy & { uploaded: string }) | undefined;
  /** The copies below the newest, newest first. */
  below: ListedCopy[];
  back: WentBackError | undefined;
}

function copyInfo({ version, vault }: OpenedCopy): CopyInfo {
  return { version, savedAt: vault.savedAt };
}

function isSameBytes(a: Uint8Array, b: Uint8Array | undefined): boolean {
  return b !== undefined && a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function isOneOf(wraps: Uint8Array[], bytes: Uint8Array): boolean {
  return wraps.some((wrap) => isSameBytes(wrap, bytes));
}

const pause = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Whether the server answered and said no, so asking again changes nothing. */
function isRefusal(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    error.status >= HTTP_BAD_REQUEST &&
    error.status < HTTP_SERVER_ERROR
  );
}

/** Whether the server answered that there is no such object. */
function isNotFound(error: unknown): boolean {
  return error instanceof ApiRequestError && error.code === 'not-found';
}

/** Records the recovery key in place, whether or not the vault had a record of one. */
function recordRecovery(vault: VaultDoc, createdAt: string) {
  vault.slots = [
    ...vault.slots.filter((slot) => slot.slotId !== RECOVERY_SLOT_ID),
    { slotId: RECOVERY_SLOT_ID, type: 'recovery', label: RECOVERY_SLOT_LABEL, createdAt },
  ];
}

function setRecoveryDate(vault: VaultDoc, createdAt: string) {
  vault.slots = vault.slots.map((slot) =>
    slot.slotId === RECOVERY_SLOT_ID ? { ...slot, createdAt } : slot,
  );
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
  private readonly swapSettleMs: number;
  private readonly setupRetryMs: number;

  private readonly seen: SeenMemory;

  private identity: string | undefined;
  private recipient: string | undefined;
  /** The server's newest vault ciphertext, in memory only. */
  private latest: StoredCopy | undefined;
  /** The SHA-256 of the copy on screen while unlocked. */
  private shown: string | undefined;
  /** The damaged newest copy already looked behind, so a refresh doesn't look again. */
  private lookedBehind: CopyMark | undefined;
  /** Copies found damaged (`copyId`), so looking further goes on where it stopped. */
  private readonly damagedCopies = new Set<string>();
  /** The vault key and what it opened so far, while a question waits for its answer. */
  private pending:
    | {
        keys: VaultKeys;
        question: OpenQuestion;
        /** The server's newest copy the question is about. */
        newest: StoredCopy;
        /** The copies below it, newest first. */
        below: ListedCopy[];
        older?: OpenedCopy;
      }
    | undefined;
  /** Unlock slot files by object name. */
  private slotFiles: Record<string, SlotFile> = {};
  /** New recovery wraps waiting to replace `keys/recovery.age`, by object name. */
  private waitingRecovery: Record<string, SlotFile> = {};
  /**
   * The replacements Settings offered to finish or undo, by `unfinishedSince`, as they were
   * first seen. Kept when a refresh finds one gone: a page opened before still means that one.
   */
  private readonly offered = new Map<string, RecoveryWraps>();
  private replacement: RecoveryReplacement | undefined;
  /** A replacement that ended before anything could be said about it: `checkRecovery` does. */
  private left: RecoveryWraps | undefined;
  /**
   * Whether the last try to find out which recovery key works failed: one replacing another, or
   * a first one.
   */
  private unchecked: 'replacement' | 'first' | undefined;
  /** Whether the last look at the server found no `keys/recovery.age`. Not when it failed. */
  private isRecoveryMissing = false;
  /** The date of the recovery key setup recorded and couldn't make, until the record is gone. */
  private unmadeRecovery: string | undefined;
  /** Passkey files of setups that failed. The vault each belongs to may have been stored. */
  private readonly strandedSlots = new Set<string>();
  /** Bumped by leaving the replacement, which may be while its passkey is being confirmed. */
  private recoveryAttempt = 0;
  /** Whether `slotFiles` was listed with the newest vault. A save reads only the vault. */
  private areSlotsFresh = false;
  /** Slot files being added, whose record isn't saved yet: not unknown. */
  private readonly addingSlots = new Set<string>();

  private started: Promise<void> | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private prompt: AbortController | undefined;
  /**
   * Bumped by every cancel and every lock, so one pressed before the prompt opens, or while
   * the vault is still being read, still counts.
   */
  private cancels = 0;
  private lastInput = 0;
  private stopWatching: (() => void)[] = [];

  constructor(private readonly options: SessionOptions) {
    this.recoveryLogN = options.recoveryLogN ?? RECOVERY_SCRYPT_LOG_N;
    this.swapSettleMs = options.swapSettleMs ?? SWAP_SETTLE_MS;
    this.setupRetryMs = options.setupRetryMs ?? SETUP_RETRY_MS;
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
      hasRecovery: this.recoveryFiles().length > 0,
      ...(this.pending ? { question: this.pending.question } : {}),
    };
  }

  /** Passkey slot files: not the recovery slot, and not a CLI's Secure Enclave slot. */
  private passkeySlotKeys(): string[] {
    return Object.entries(this.slotFiles)
      .filter(([key, { bytes }]) => key !== RECOVERY_KEY && !isCliSlotFile(bytes))
      .map(([key]) => key);
  }

  /**
   * Slot files `vault` doesn't list, once they are `UNKNOWN_SLOT_AGE_MS` old. The recovery
   * slot always has its own row. Files from before a newer vault can only confirm the ones
   * already shown: another device may have removed a slot with its file.
   */
  private unknownSlots(vault: VaultDoc): UnknownSlot[] {
    const listed = new Set(vault.slots.map((s) => slotKey(s.slotId)));
    const shown = new Set(this.snapshot.unknownSlots?.map((s) => slotKey(s.slotId)));
    const oldEnough = this.options.host.now() - UNKNOWN_SLOT_AGE_MS;
    return Object.entries(this.slotFiles)
      .filter(
        ([key, { uploaded }]) =>
          key !== RECOVERY_KEY &&
          !listed.has(key) &&
          !this.addingSlots.has(key) &&
          Date.parse(uploaded) <= oldEnough &&
          (this.areSlotsFresh || shown.has(key)),
      )
      .map(([key, { bytes, uploaded }]): UnknownSlot => ({
        slotId: slotIdOf(key),
        type: isCliSlotFile(bytes) ? 'cli' : 'passkey',
        uploaded,
      }))
      .toSorted((a, b) => a.uploaded.localeCompare(b.uploaded));
  }

  private updateUnknownSlots() {
    const { vault } = this.snapshot;
    if (vault) this.update({ unknownSlots: this.unknownSlots(vault) });
  }

  /** The recovery wrap in place, then the ones waiting to replace it, newest first. */
  private recoveryFiles(): SlotFile[] {
    const current = this.slotFiles[RECOVERY_KEY];
    return [...(current ? [current] : []), ...this.unfinishedRecovery().map(([, file]) => file)];
  }

  /**
   * Waiting wraps that never took their place, newest first. One with the bytes of the wrap in
   * place did, and only its removal failed.
   */
  private unfinishedRecovery(): [key: string, file: SlotFile][] {
    const current = this.slotFiles[RECOVERY_KEY];
    return Object.entries(this.waitingRecovery)
      .filter(([, { bytes }]) => !current || !isSameBytes(bytes, current.bytes))
      .toSorted(([, a], [, b]) => b.uploaded.localeCompare(a.uploaded));
  }

  /** What Settings shows of the recovery key. */
  private recoveryState(vault: VaultDoc): Pick<SessionSnapshot, 'recovery' | 'noRecovery'> {
    if (this.unchecked === 'first') {
      return { recovery: undefined, noRecovery: { kind: 'unchecked', isShown: true } };
    }
    const recovery = this.recoveryInfo(vault);
    if (recovery) return { recovery, noRecovery: undefined };
    if (!this.isRecoveryMissing) {
      return { recovery, noRecovery: { kind: 'unchecked', isShown: false } };
    }
    const [waiting] = this.unfinishedRecovery();
    const since = waiting && { waitingSince: waiting[1].uploaded };
    return { recovery, noRecovery: { kind: 'none', ...since } };
  }

  /**
   * The date is the later of the vault's record and the file's own time: an older copy made
   * the newest, or a replacement whose save failed, has the record of an earlier key.
   */
  private recoveryInfo(vault: VaultDoc): RecoveryInfo | undefined {
    const current = this.slotFiles[RECOVERY_KEY];
    if (!current) return undefined;
    const record = vault.slots.find(
      (s) => s.slotId === RECOVERY_SLOT_ID && s.createdAt !== this.unmadeRecovery,
    );
    const isRecordLater = record && Date.parse(record.createdAt) >= Date.parse(current.uploaded);
    const [unfinished] = this.unfinishedRecovery();
    const since = unfinished?.[1].uploaded;
    if (since !== undefined && !this.offered.has(since)) {
      this.offered.set(since, this.recoveryWraps());
    }
    return {
      madeAt: isRecordLater ? record.createdAt : current.uploaded,
      ...(since === undefined ? {} : { unfinishedSince: since }),
      ...(this.unchecked ? { isUnchecked: true } : {}),
      ...(record ? {} : { isUnrecorded: true }),
    };
  }

  private updateRecovery() {
    const { vault } = this.snapshot;
    if (vault) this.update(this.recoveryState(vault));
  }

  private now(): string {
    return new Date(this.options.host.now()).toISOString();
  }

  /** Lists the vault's copies and the unlock files, and fetches what's new. */
  private async pull(): Promise<Pulled> {
    const seen = await this.seen.get();
    const [vaults] = await Promise.all([this.options.storage.list(VAULT_PREFIX), this.pullSlots()]);
    this.areSlotsFresh = true;
    return this.readNewestBytes(vaults, seen);
  }

  /** Lists `keys/` and `recovery/`, and fetches the files that are new. */
  private async pullSlots(): Promise<void> {
    const [slotFiles, waitingRecovery] = await Promise.all([
      this.fetchNew(KEYS_PREFIX, this.slotFiles),
      this.fetchNew(WAITING_RECOVERY_PREFIX, this.waitingRecovery),
    ]);
    this.waitingRecovery = waitingRecovery;
    await this.keepSlots(slotFiles);
  }

  /**
   * Keeps the files a listing of `keys/` gave. When the recovery key's isn't among them, it
   * counts as missing only once the server says so when asked for that file too.
   */
  private async keepSlots(slotFiles: Record<string, SlotFile>): Promise<void> {
    this.slotFiles = slotFiles;
    this.isRecoveryMissing = false;
    if (RECOVERY_KEY in slotFiles) return;
    this.isRecoveryMissing = await this.options.storage.get(RECOVERY_KEY).then(
      () => false,
      (error: unknown) => isNotFound(error),
    );
  }

  /**
   * `pullSlots` for the recovery wraps. Waiting ones first, so one that takes its place
   * meanwhile is seen at least once; then the one in place, always fetched again.
   */
  private async pullRecovery(): Promise<void> {
    this.waitingRecovery = await this.fetchNew(WAITING_RECOVERY_PREFIX, this.waitingRecovery);
    const { [RECOVERY_KEY]: _current, ...known } = this.slotFiles;
    await this.keepSlots(await this.fetchNew(KEYS_PREFIX, known));
  }

  /**
   * Every file under `prefix`, fetching only the ones that aren't in `known`. One that another
   * device removes between the listing and the fetch is left out.
   */
  private async fetchNew(
    prefix: string,
    known: Record<string, SlotFile>,
  ): Promise<Record<string, SlotFile>> {
    const { storage } = this.options;
    const fetchOne = async ({
      key,
      uploaded,
    }: ObjectInfo): Promise<[key: string, file: SlotFile][]> => {
      const kept = known[key];
      if (kept?.uploaded === uploaded) return [[key, kept]];
      try {
        return [[key, { bytes: await storage.get(key), uploaded }]];
      } catch (error) {
        if (isNotFound(error) && isDeletableKey(key)) return [];
        throw error;
      }
    };
    const files = await Promise.all((await storage.list(prefix)).map(fetchOne));
    return Object.fromEntries(files.flat());
  }

  /** `pull` without the slots, for a save. */
  private async pullVault(): Promise<Pulled> {
    const seen = await this.seen.get();
    const pulled = await this.readNewestBytes(await this.options.storage.list(VAULT_PREFIX), seen);
    this.areSlotsFresh = false;
    return pulled;
  }

  /**
   * Fetches the newest of the listed copies when it isn't the one in memory, and compares it
   * with what this device had seen. `seen` is read before the listing: another tab may save
   * and remember a newer copy in between.
   */
  private async readNewestBytes(vaults: ObjectInfo[], seen: SeenCopy | undefined): Promise<Pulled> {
    const [first, ...below] = listedCopies(vaults);
    if (!first) {
      if (this.latest) throw new Error('The vault is missing on the server.');
      return { newest: undefined, below, back: undefined };
    }
    const kept = this.latest;
    const newest =
      kept?.version === first.version && kept.uploaded === first.uploaded
        ? { ...kept, uploaded: first.uploaded }
        : await fetchCopy(this.options.storage, first);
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
   * themselves are at fault; a newer format throws `VaultFormatError`, and a failure this
   * build doesn't know is never the copy's (`OpenFailedError`).
   */
  private async readCopy(identity: string, copy: StoredCopy): Promise<OpenedCopy> {
    try {
      const plain = await this.options.crypto.decrypt(identity, copy.bytes);
      return { version: copy.version, sha256: copy.sha256, vault: decodeVault(plain) };
    } catch (cause) {
      if (cause instanceof DamagedFileError || cause instanceof BrokenVaultError) {
        throw new UnreadableCopyError(copy, { cause });
      }
      if (cause instanceof VaultFormatError || cause instanceof CryptoStoppedError) throw cause;
      throw new OpenFailedError({ cause });
    }
  }

  /** `readCopy`, trying once more on bytes fetched again before it calls the copy unreadable. */
  private async readTwice(
    identity: string,
    copy: StoredCopy & { uploaded: string },
  ): Promise<OpenedCopy> {
    try {
      return await this.readCopy(identity, copy);
    } catch (error) {
      if (!(error instanceof UnreadableCopyError)) throw error;
    }
    const { version, uploaded, bytes } = copy;
    const again = await fetchCopy(this.options.storage, { version, uploaded, size: bytes.length });
    if (this.latest?.version === version) this.latest = again;
    return this.readCopy(identity, again);
  }

  /** Opens the newest copy, and remembers it as seen once its bytes are known to be right. */
  private async readNewest(identity: string, newest: StoredCopy & { uploaded: string }) {
    try {
      const opened = await this.readTwice(identity, newest);
      await this.seen.raise(opened);
      return opened;
    } catch (error) {
      if (error instanceof UnreadableCopyError) await this.seen.raise(error.copy);
      if (error instanceof VaultFormatError) await this.seen.raise(newest);
      throw error;
    }
  }

  /**
   * The newest of `copies` (newest first) that opens, trying at most `MAX_LOOK_BACK` new
   * ones, one at a time; ones found damaged before aren't read again. One in a newer format
   * stops the search: this build must not pass over it.
   */
  private async findOlder(identity: string, copies: ListedCopy[]): Promise<Search> {
    if (this.options.lookBack === false) return { tried: 0, untried: copies.length };
    const left = copies.filter((copy) => !this.damagedCopies.has(copyId(copy)));
    const count = () => {
      const untried = left.filter((copy) => !this.damagedCopies.has(copyId(copy))).length;
      return { tried: copies.length - untried, untried };
    };
    for (const copy of left.slice(0, MAX_LOOK_BACK)) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, and most vaults stop at the first
        const stored = await fetchCopy(this.options.storage, copy);
        // oxlint-disable-next-line no-await-in-loop
        const opened = await this.readTwice(identity, stored);
        const { tried, untried } = count();
        return { opened, tried: tried + 1, untried: untried - 1 };
      } catch (error) {
        // One deleted on the server since the listing can't be opened either.
        if (!isNotFound(error) && !(error instanceof UnreadableCopyError)) throw error;
        this.damagedCopies.add(copyId(copy));
      }
    }
    return count();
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
    const passkeySlot = slotKey(ref.slotId);
    this.strandedSlots.add(passkeySlot);
    const slotUploaded = await this.putInSetup(passkeySlot, wrapped);
    let uploaded: string | undefined;
    try {
      uploaded = await this.putInSetup(vaultKey(FIRST_VAULT_VERSION), vaultBytes);
    } catch (error) {
      // Another vault has the name, so this one can't be stored anymore. After any other failure
      // it may be, or may still land, and then this passkey is the only way in.
      if (!(error instanceof ConflictError)) throw error;
      this.strandedSlots.delete(passkeySlot);
      await storage.delete(passkeySlot).catch(() => undefined);
      throw new Error('A vault was just set up. Reload Keys to open it.', { cause: error });
    }
    this.strandedSlots.delete(passkeySlot);
    await this.removeStrandedSlots();

    this.slotFiles = { [passkeySlot]: { bytes: wrapped, uploaded: slotUploaded ?? createdAt } };
    // It was, when setup began. From here only a new look may say so.
    this.isRecoveryMissing = false;
    const isRecoveryStored = await this.putInSetup(RECOVERY_KEY, recoveryWrap).then(
      (at) => {
        this.slotFiles[RECOVERY_KEY] = { bytes: recoveryWrap, uploaded: at ?? createdAt };
        return true;
      },
      () => false,
    );
    const sha256 = await sha256Hex(vaultBytes);
    this.latest = { version: FIRST_VAULT_VERSION, bytes: vaultBytes, sha256, uploaded };
    await this.seen.reset(this.latest);
    await hints?.putHint({ rpId, ...ref });
    if (!isRecoveryStored) this.unmadeRecovery = createdAt;
    this.becomeUnlocked({ identity, recipient }, { version: FIRST_VAULT_VERSION, sha256, vault });
    if (isRecoveryStored) return { recoveryKey };
    // Shows what the server has, and takes the record of a key nobody was shown out of the vault.
    await this.refresh();
    throw new NoRecoveryKeyError();
  }

  /**
   * Creates one of setup's objects, trying a few times. An earlier try may have stored it and
   * lost the answer, so a name that's taken is looked at: the same bytes are this one. Throws
   * `ConflictError` when others are there. After any other error it may still be stored.
   */
  private async putInSetup(key: string, bytes: Uint8Array): Promise<string | undefined> {
    const { storage } = this.options;
    const isStored = async () => {
      if (isSameBytes(await storage.get(key), bytes)) return true;
      throw new ConflictError(key);
    };
    for (let tries = 1; ; tries++) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one try after another
        return await storage.put(key, bytes);
      } catch (error) {
        const isLast = tries === SETUP_TRIES || isRefusal(error);
        if (error instanceof ConflictError || isLast) {
          // oxlint-disable-next-line no-await-in-loop
          const found = await isStored().catch((cause: unknown) => {
            if (cause instanceof ConflictError) throw cause;
            return false;
          });
          if (found) return undefined;
        }
        if (isLast) throw error instanceof ConflictError ? new OfflineError() : error;
      }
      // oxlint-disable-next-line no-await-in-loop
      await pause(this.setupRetryMs * 2 ** (tries - 1));
    }
  }

  /** Once this setup's vault is stored, no earlier one can be, and its passkey opens nothing. */
  private async removeStrandedSlots(): Promise<void> {
    for (const key of this.strandedSlots) {
      // oxlint-disable-next-line no-await-in-loop -- none, unless a setup failed before
      await this.options.storage.delete(key).catch(() => undefined);
    }
    this.strandedSlots.clear();
  }

  /** Takes the record of the recovery key setup couldn't make out of the vault. */
  private async dropUnmadeRecovery(): Promise<void> {
    const { unmadeRecovery } = this;
    if (unmadeRecovery === undefined || this.identity === undefined) return;
    if (this.snapshot.readOnly) return;
    const isUnmade = (s: VaultDoc['slots'][number]) =>
      s.slotId === RECOVERY_SLOT_ID && s.createdAt === unmadeRecovery;
    await this.saveNow((draft) => {
      draft.slots = draft.slots.filter((slot) => !isUnmade(slot));
    });
    this.unmadeRecovery = undefined;
  }

  async unlockWithPasskey(): Promise<void> {
    const cancelsAtStart = this.cancels;
    await this.start();
    this.requireLocked();
    const slots = new Map(
      this.passkeySlotKeys().map((key) => [
        slotIdOf(key),
        this.slotFiles[key]?.bytes ?? new Uint8Array(),
      ]),
    );
    if (slots.size === 0) throw new Error('This vault has no passkeys. Use the recovery key.');
    const { passkeys, hints, rpId } = this.options;
    const known = (await hints?.getHints(rpId)) ?? [];
    const { secret, ref } = await this.withPrompt(
      (signal) => passkeys.unwrap(slots, known, signal),
      cancelsAtStart,
    );
    await hints?.putHint({ rpId, ...ref });
    await this.open(secret, cancelsAtStart);
  }

  async unlockWithRecovery(recoveryKey: string): Promise<void> {
    const cancelsAtStart = this.cancels;
    await this.start();
    this.requireLocked();
    const passphrase = normalizeRecoveryKey(recoveryKey);
    if (passphrase === undefined) throw new WrongRecoveryKeyError();
    // This screen may have been open since before the recovery key was replaced.
    await this.enqueue(() => this.pullRecovery());
    this.requireStillOpening(cancelsAtStart);
    let cause: unknown;
    for (const { bytes } of this.recoveryFiles()) {
      let identity: string;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one, unless a replacement is unfinished
        identity = await this.options.crypto.unwrapWithPassphrase(passphrase, bytes);
      } catch (error) {
        cause = error;
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- returns
      await this.open(identity, cancelsAtStart);
      return;
    }
    throw new WrongRecoveryKeyError({ cause });
  }

  /**
   * Unlocks with a slot the caller opens itself: the CLI's Secure Enclave key
   * (`cli/enclave.ts`). `open` gets every slot file by slot id and returns the
   * vault identity.
   */
  async unlockWithSlot(
    open: (slots: ReadonlyMap<string, Uint8Array>) => Promise<string>,
  ): Promise<void> {
    const cancelsAtStart = this.cancels;
    await this.start();
    this.requireLocked();
    const slots = new Map(
      Object.entries(this.slotFiles).map(([key, { bytes }]) => [slotIdOf(key), bytes]),
    );
    await this.open(await open(slots), cancelsAtStart);
  }

  private requireLocked(): void {
    if (this.snapshot.status.kind === 'unavailable') throw new OfflineError();
    if (this.snapshot.status.kind !== 'locked') {
      throw new Error('There is no locked vault to open.');
    }
  }

  /** After a wait while opening: a lock or a cancel meanwhile ends it, and nothing opens. */
  private requireStillOpening(cancelsAtStart: number): void {
    if (this.cancels !== cancelsAtStart) throw new PasskeyCancelledError();
    this.requireLocked();
  }

  private async open(identity: string, cancelsAtStart: number) {
    const recipient = await this.options.crypto.recipientOf(identity);
    await this.openWith({ identity, recipient }, cancelsAtStart);
  }

  /**
   * Fetches the newest vault, so opening it needs the server, then decrypts it. When it
   * isn't what this device saw, or is damaged, asks first (`question`) and throws.
   */
  private async openWith(keys: VaultKeys, cancelsAtStart: number) {
    const { newest, below, back } = await this.enqueue(() => this.pull());
    this.requireStillOpening(cancelsAtStart);
    if (!newest) throw new Error('There is no locked vault to open.');
    if (back) {
      const { change, seen, server } = back;
      this.ask({ keys, newest, below, question: { kind: 'went-back', change, seen, server } });
      throw back;
    }
    let opened: OpenedCopy;
    try {
      opened = await this.readNewest(keys.identity, newest);
    } catch (error) {
      this.requireStillOpening(cancelsAtStart);
      if (!(error instanceof UnreadableCopyError)) throw error;
      const damaged = { version: newest.version, savedAt: newest.uploaded };
      const search = await this.findOlder(keys.identity, below);
      this.requireStillOpening(cancelsAtStart);
      this.askAboutDamage({ keys, newest: error.copy, below }, damaged, search);
      throw new DamagedVaultError(damaged, search.opened && copyInfo(search.opened));
    }
    this.requireStillOpening(cancelsAtStart);
    this.becomeUnlocked(keys, opened);
  }

  private askAboutDamage(
    about: { keys: VaultKeys; newest: StoredCopy; below: ListedCopy[] },
    damaged: CopyInfo,
    { opened, tried, untried }: Search,
  ) {
    this.ask({
      ...about,
      question: {
        kind: 'damaged',
        damaged,
        tried,
        untried,
        ...(opened ? { older: copyInfo(opened) } : {}),
      },
      ...(opened ? { older: opened } : {}),
    });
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
      this.lookedBehind = newest;
      this.becomeUnlocked(keys, older, {
        reason: 'damaged',
        damaged: question.damaged,
        shown: copyInfo(older),
        untried: 0,
      });
      return;
    }
    const cancelsAtStart = this.cancels;
    await this.seen.reset(newest);
    try {
      await this.openWith(keys, cancelsAtStart);
    } catch (error) {
      // Opening may have asked the next question; anything else ends this one.
      if (this.pending === pending) this.cancelOpening();
      throw error;
    }
  }

  lookFurther(): Promise<void> {
    return this.pending ? this.lookBelow(this.pending) : this.enqueue(() => this.lookBetween());
  }

  /** The next copies for the question on the lock screen. */
  private async lookBelow(pending: NonNullable<Session['pending']>): Promise<void> {
    const { question, keys, newest, below } = pending;
    if (question.kind !== 'damaged' || question.untried === 0 || question.older) return;
    // Starts the time the question may wait again.
    this.ask(pending);
    const search = await this.findOlder(keys.identity, below);
    // Answered with no, locked or timed out meanwhile.
    if (this.pending !== pending) return;
    this.askAboutDamage({ keys, newest, below }, question.damaged, search);
  }

  /** The next copies between the open one and the damaged newest. */
  private async lookBetween(): Promise<void> {
    const { identity } = this.requireUnlocked();
    try {
      await this.refreshOpen(identity, await this.pull(), true);
    } catch (error) {
      this.update({ sync: this.failedSync(error) });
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
      unknownSlots: this.unknownSlots(vault),
      ...this.recoveryState(vault),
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
    if (this.replacement) this.left = this.replacement.wraps;
    this.recoveryAttempt++;
    this.replacement = undefined;
    if (this.snapshot.status.kind !== 'unlocked') return;
    this.update({
      status: this.lockedStatus(),
      vault: undefined,
      readOnly: undefined,
      unknownSlots: undefined,
      recovery: undefined,
      noRecovery: undefined,
    });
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
    const mine = structuredClone(vault);
    change(mine);
    mine.savedAt = this.now();
    this.update({ sync: { kind: 'saving' } });
    const open = { version: this.snapshot.version ?? 0, sha256: this.shown ?? '', vault };
    try {
      await this.saveOver(open, mine, { identity, recipient });
    } catch (error) {
      this.update({ sync: this.failedSync(error) });
      // The server's newest copy isn't one to save on: turn read only and say why.
      if (error instanceof DamagedVaultError || error instanceof WentBackError) {
        await this.refreshNow();
      }
      throw error;
    }
  }

  /**
   * Saves `doc`, a change made on `open`, as the version after the server's newest. When the
   * newest isn't `open` (another device saved, or the server went back and went on), the
   * change is re-applied on the newest first. Tries up to MAX_SAVE_ATTEMPTS writes.
   */
  private async saveOver(open: OpenedCopy, doc: VaultDoc, keys: VaultKeys): Promise<void> {
    let base = open;
    let mine = doc;
    for (let tries = 0; tries < MAX_SAVE_ATTEMPTS; tries++) {
      // oxlint-disable-next-line no-await-in-loop -- each try starts from what the last one met
      const newest = await this.newestToSaveOn(keys.identity, base);
      if (newest !== base) {
        mine = rebase(base.vault, mine, newest.vault);
        base = newest;
      }
      const version = base.version + 1;
      // oxlint-disable-next-line no-await-in-loop
      const bytes = await this.options.crypto.encrypt(keys.recipient, encodeVault(mine));
      try {
        // oxlint-disable-next-line no-await-in-loop
        const uploaded = await this.options.storage.put(vaultKey(version), bytes);
        // oxlint-disable-next-line no-await-in-loop
        await this.commit(mine, { version, bytes, uploaded });
        return;
      } catch (error) {
        if (!(error instanceof ConflictError)) throw error;
      }
    }
    throw new SaveFailedError();
  }

  /**
   * The server's newest copy: `base` itself when it still is. A copy with the number, size
   * and time of the one in memory isn't fetched again, so this is one listing per save.
   */
  private async newestToSaveOn(identity: string, base: OpenedCopy): Promise<OpenedCopy> {
    const { newest, back } = await this.pullVault();
    if (!newest) throw new Error('The vault is missing on the server.');
    if (back) throw back;
    if (isSameCopy(newest, base)) return base;
    try {
      return await this.readNewest(identity, newest);
    } catch (error) {
      if (!(error instanceof UnreadableCopyError)) throw error;
      throw new DamagedVaultError({ version: newest.version, savedAt: newest.uploaded });
    }
  }

  private async commit(vault: VaultDoc, copy: Omit<StoredCopy, 'sha256'>) {
    const latest = { ...copy, sha256: await sha256Hex(copy.bytes) };
    this.latest = latest;
    await this.seen.raise(latest);
    // A lock while the save was in flight must not bring the vault back.
    this.showIfUnlocked({ version: latest.version, sha256: latest.sha256, vault });
  }

  makeNewest(): Promise<'saved' | 'opened'> {
    return this.enqueue(() => this.makeNewestNow());
  }

  private async makeNewestNow(): Promise<'saved' | 'opened'> {
    const { identity, recipient, vault } = this.requireUnlocked();
    const { readOnly } = this.snapshot;
    if (readOnly?.reason !== 'damaged') throw new NewestChangedError();
    if (readOnly.untried > 0) throw new UntriedCopiesError();
    const { storage, crypto } = this.options;
    this.update({ sync: { kind: 'saving' } });
    try {
      const { newest, back } = await this.pull();
      // Only on top of the damaged copy the person was told about.
      if (back || !newest || !isSameCopy(newest, this.lookedBehind)) throw new NewestChangedError();
      const opened = await this.readAgain(identity, newest);
      if (opened) {
        this.lookedBehind = undefined;
        this.showIfUnlocked(opened);
        return 'opened';
      }
      const doc = { ...structuredClone(vault), savedAt: this.now() };
      // This copy may be from before the recovery key was replaced.
      const recovery = this.recoveryInfo(vault);
      if (recovery) setRecoveryDate(doc, recovery.madeAt);
      const version = newest.version + 1;
      const bytes = await crypto.encrypt(recipient, encodeVault(doc));
      const uploaded = await storage.put(vaultKey(version), bytes).catch((error: unknown) => {
        throw error instanceof ConflictError ? new NewestChangedError() : error;
      });
      await this.commit(doc, { version, bytes, uploaded });
      return 'saved';
    } catch (error) {
      if (error instanceof NewestChangedError) await this.refreshNow();
      else this.update({ sync: this.failedSync(error) });
      throw error;
    }
  }

  /** The damaged newest copy from bytes fetched again: opened, or undefined when it still doesn't. */
  private async readAgain(
    identity: string,
    { version, uploaded, bytes, sha256 }: StoredCopy & { uploaded: string },
  ): Promise<OpenedCopy | undefined> {
    const again = await fetchCopy(this.options.storage, { version, uploaded, size: bytes.length });
    if (again.sha256 !== sha256) {
      this.latest = again;
      throw new NewestChangedError();
    }
    try {
      return await this.readCopy(identity, again);
    } catch (error) {
      if (error instanceof UnreadableCopyError) return undefined;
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
      const pulled = await this.pull();
      const { newest } = pulled;
      if (this.identity !== undefined && newest) {
        await this.refreshOpen(this.identity, pulled);
        await this.dropUnmadeRecovery();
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
   * damaged, the vault on screen stays and turns read only. `further` goes on looking
   * between the two after copies were left untried.
   */
  private async refreshOpen(
    identity: string,
    { newest, below, back }: Pulled,
    further = false,
  ): Promise<void> {
    const { vault, version, readOnly } = this.snapshot;
    if (!newest || !vault || version === undefined || this.shown === undefined) return;
    const open: OpenedCopy = { version, sha256: this.shown, vault };
    if (back) {
      const { change, seen, server } = back;
      this.show(open, { reason: 'went-back', change, seen, server, shown: copyInfo(open) });
      return;
    }
    if (newest.sha256 === open.sha256) {
      await this.seen.raise(newest);
      this.showIfUnlocked({ ...open, version: newest.version });
      return;
    }
    const isKnown = readOnly?.reason === 'damaged' && isSameCopy(newest, this.lookedBehind);
    if (isKnown && !further) {
      this.showIfUnlocked(open, readOnly);
      return;
    }
    let damaged: StoredCopy = newest;
    if (!isKnown) {
      try {
        this.showIfUnlocked(await this.readNewest(identity, newest));
        return;
      } catch (error) {
        if (!(error instanceof UnreadableCopyError)) throw error;
        damaged = error.copy;
      }
    }
    // Another device may have saved good copies between the one on screen and the damaged one.
    const between = below.filter((copy) => copy.version > open.version);
    const search = await this.findOlder(identity, between);
    const kept = search.opened ?? open;
    this.lookedBehind = damaged;
    this.showIfUnlocked(kept, {
      reason: 'damaged',
      damaged: { version: newest.version, savedAt: newest.uploaded },
      shown: copyInfo(kept),
      untried: search.opened ? 0 : search.untried,
    });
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
    const bytes = await wrap(identity);
    const key = slotKey(slot.slotId);
    this.addingSlots.add(key);
    try {
      const createdAt = this.now();
      const uploaded = (await this.options.storage.put(key, bytes)) ?? createdAt;
      this.slotFiles = { ...this.slotFiles, [key]: { bytes, uploaded } };
      await this.save((draft) => {
        draft.slots = draft.slots.filter((s) => s.slotId !== slot.slotId);
        draft.slots.push({ ...slot, createdAt });
      });
    } catch (error) {
      // Nothing lists the file, so it goes too. When that fails, Settings shows it as unknown.
      if (wroteNothing(error)) await this.deleteSlotFile(slot.slotId).catch(() => undefined);
      throw error;
    } finally {
      this.addingSlots.delete(key);
      this.updateUnknownSlots();
    }
  }

  private async deleteSlotFile(slotId: string): Promise<void> {
    const key = slotKey(slotId);
    if (key in this.slotFiles) {
      await this.options.storage.delete(key);
      const { [key]: _removed, ...rest } = this.slotFiles;
      this.slotFiles = rest;
    }
    await this.options.hints?.removeHint(slotId);
  }

  private isListed(slotId: string): boolean {
    return this.snapshot.vault?.slots.some((s) => s.slotId === slotId) ?? false;
  }

  async removeSlot(slotId: string): Promise<void> {
    this.requireWritable();
    const key = slotKey(slotId);
    const wasListed = this.isListed(slotId);
    if (!wasListed) {
      // What looked unknown may be listed by now, or gone.
      await this.refresh();
      this.requireWritable();
      const { sync } = this.snapshot;
      if (sync.kind === 'error') throw new Error(sync.message);
      if (this.isListed(slotId)) throw new SlotListedError();
    }
    const passkeys = this.passkeySlotKeys();
    if (passkeys.includes(key)) {
      const others = passkeys.filter((other) => other !== key);
      // An unknown passkey may not be the person's own, so it doesn't count as another way in.
      const left = wasListed ? others.filter((other) => this.isListed(slotIdOf(other))) : others;
      if (left.length === 0) throw new LastPasskeyError();
    }
    await this.deleteSlotFile(slotId);
    this.updateUnknownSlots();
    if (!wasListed) return;
    await this.save((draft) => {
      draft.slots = draft.slots.filter((s) => s.slotId !== slotId);
    });
  }

  /**
   * Asks for a passkey although the vault is open, so nobody at an unlocked browser gets
   * past it. Prompts before anything is fetched, while the click still counts.
   */
  private async confirmWithPasskey(): Promise<void> {
    const cancelsAtStart = this.cancels;
    const { identity } = this.requireWritable();
    const slots = new Map(
      this.passkeySlotKeys().map((key) => [
        slotIdOf(key),
        this.slotFiles[key]?.bytes ?? new Uint8Array(),
      ]),
    );
    if (slots.size === 0) throw new NoPasskeyError();
    const { passkeys, hints, rpId } = this.options;
    const known = (await hints?.getHints(rpId)) ?? [];
    const { secret } = await this.withPrompt(
      (signal) => passkeys.unwrap(slots, known, signal),
      cancelsAtStart,
    );
    if (secret !== identity) throw new WrongPasskeyError();
    await this.refresh();
    this.requireWritable();
    const { sync } = this.snapshot;
    if (sync.kind === 'error') throw new Error(sync.message);
  }

  /** The wrap in place and the ones waiting, as last read. */
  /**
   * What Finish and Undo are about. Never the wraps there now when none waits: the one in place
   * would then pass for the old one, though it may be the new one.
   */
  private offeredWraps(since: string | undefined): RecoveryWraps {
    const wraps = since === undefined ? undefined : this.offered.get(since);
    if (!wraps) {
      throw new Error('This was already finished or undone. Check the date in Settings.');
    }
    return wraps;
  }

  private recoveryWraps(): RecoveryWraps {
    const current = this.slotFiles[RECOVERY_KEY];
    if (!current) throw new Error(NO_RECOVERY_FILE);
    const fresh = this.unfinishedRecovery().map(([, { bytes }]) => bytes);
    return { old: current.bytes, fresh, isStored: fresh.length > 0 };
  }

  /** `confirmWithPasskey` for the recovery key: leaving meanwhile ends it. */
  private async confirmRecoveryChange(): Promise<void> {
    const attempt = ++this.recoveryAttempt;
    await this.confirmWithPasskey();
    if (attempt !== this.recoveryAttempt) throw new PasskeyCancelledError();
  }

  async startRecoveryReplacement(): Promise<SetupResult> {
    await this.confirmRecoveryChange();
    if (this.unfinishedRecovery().length > 0) {
      throw new Error('A new recovery key is already waiting. Finish or undo it first.');
    }
    const newKey = generateRecoveryKey();
    this.replacement = { newKey, wraps: this.recoveryWraps() };
    return { recoveryKey: newKey };
  }

  async startFirstRecovery(): Promise<SetupResult> {
    await this.confirmRecoveryChange();
    if (this.slotFiles[RECOVERY_KEY]) {
      throw new Error('There is a recovery key now. Go back to Settings to see it.');
    }
    if (!this.isRecoveryMissing) throw new Error('Keys couldn’t check. Try again.');
    const newKey = generateRecoveryKey();
    this.replacement = {
      newKey,
      wraps: { fresh: [], isStored: false },
      waiting: Object.keys(this.waitingRecovery),
    };
    return { recoveryKey: newKey };
  }

  async resumeRecoveryReplacement(since?: string): Promise<RecoveryOutcome | undefined> {
    const shown = this.offeredWraps(since);
    await this.confirmRecoveryChange();
    if (this.isFreshWaiting(shown)) {
      this.replacement = { wraps: this.recoveryWraps() };
      return undefined;
    }
    this.left = shown;
    return this.checkRecovery();
  }

  cancelRecoveryReplacement(): void {
    if (this.unchecked && this.replacement) this.left = this.replacement.wraps;
    this.recoveryAttempt++;
    this.replacement = undefined;
  }

  async finishRecoveryReplacement(typed: string): Promise<RecoveryOutcome> {
    const { replacement } = this;
    if (!replacement) throw new LockedError();
    const key = normalizeRecoveryKey(typed);
    const { newKey } = replacement;
    if (key === undefined || (newKey !== undefined && key !== newKey)) {
      throw new NotNewRecoveryKeyError();
    }
    const { identity } = this.requireWritable();
    const outcome = await this.changeRecovery(() =>
      replacement.wraps.old
        ? this.replaceRecovery(replacement, { key, identity })
        : this.createRecovery(replacement, { key, identity }),
    );
    if (outcome.works === 'new') {
      // The new key is in place whatever becomes of its date, which `recoveryInfo` makes up for.
      const madeAt = this.now();
      await this.save((draft) => recordRecovery(draft, madeAt)).catch(() => undefined);
    }
    const canTryAgain =
      outcome.works === 'unknown' ||
      outcome.works === 'none' ||
      (outcome.works === 'old' && outcome.newKey !== 'removed');
    if (!canTryAgain && this.replacement === replacement) this.replacement = undefined;
    return outcome;
  }

  async undoRecoveryReplacement(since?: string): Promise<RecoveryOutcome> {
    // The ones the person saw, which may be gone or in place by now.
    const wraps = this.offeredWraps(since);
    await this.confirmRecoveryChange();
    this.replacement = undefined;
    // For a lock meanwhile.
    this.left = wraps;
    const outcome = await this.changeRecovery(async () => {
      const isShown = (key: string) =>
        wraps.fresh.some((bytes) => isSameBytes(bytes, this.waitingRecovery[key]?.bytes));
      // What a failure left is in the outcome.
      await this.removeWaiting(isShown).catch(() => undefined);
      return this.whichWorks(wraps);
    });
    this.forgetLeft(wraps, outcome);
    return outcome;
  }

  async checkRecovery(): Promise<RecoveryOutcome | undefined> {
    const { left } = this;
    if (!left) return undefined;
    this.requireUnlocked();
    const outcome = await this.changeRecovery(() => this.whichWorks(left));
    this.forgetLeft(left, outcome);
    return outcome;
  }

  /** Nothing is left to check once an outcome was found, and Keys is open to say it. */
  private forgetLeft(wraps: RecoveryWraps, { works }: RecoveryOutcome): void {
    const isOpen = this.identity !== undefined;
    if (works !== 'unknown' && isOpen && this.left === wraps) this.left = undefined;
  }

  /** Runs one step on the recovery key, and shows what it found in Settings. */
  private async changeRecovery(step: () => Promise<RecoveryOutcome>): Promise<RecoveryOutcome> {
    try {
      return await this.enqueue(step);
    } finally {
      this.updateRecovery();
    }
  }

  /**
   * Which recovery key works: the only answer anything said about it may come from. Reads the
   * wrap in place from the server now, whatever earlier answers said. Every way of replacing,
   * finishing, undoing and trying again ends here.
   *
   * `typed` is the new key when the person just typed it. It's tested against the wrap in
   * place, unless the outcome says nothing against it.
   */
  private async whichWorks(
    wraps: RecoveryWraps,
    typed?: TypedRecoveryKey,
  ): Promise<RecoveryOutcome> {
    const isFirst = wraps.old === undefined;
    const read = isFirst ? this.readFirst(wraps, typed) : this.readWhichWorks(wraps, typed);
    const outcome = await read.catch((): RecoveryOutcome => ({
      ...(isFirst && { isFirst }),
      works: 'unknown',
    }));
    this.unchecked = outcome.works === 'unknown' ? (isFirst ? 'first' : 'replacement') : undefined;
    return outcome;
  }

  /** `readWhichWorks` for a first key. */
  private async readFirst(
    { fresh }: RecoveryWraps,
    typed: TypedRecoveryKey | undefined,
  ): Promise<FirstRecoveryOutcome> {
    await this.pullRecovery();
    const live = this.slotFiles[RECOVERY_KEY]?.bytes;
    if (!live) {
      if (!this.isRecoveryMissing) throw new Error(NO_RECOVERY_FILE);
      return { isFirst: true, works: 'none' };
    }
    const isNew = typed ? await this.opens(typed, live) : isOneOf(fresh, live);
    return { isFirst: true, works: isNew ? 'new' : 'another' };
  }

  private async readWhichWorks(
    wraps: RecoveryWraps,
    typed: TypedRecoveryKey | undefined,
  ): Promise<RecoveryOutcome> {
    let live = await this.readRecovery();
    if (this.isFreshWaiting(wraps)) wraps.isStored = true;
    else if (wraps.isStored && isSameBytes(live, wraps.old)) {
      // Undone, unless a swap that had already found the new wrap is on its last write.
      await pause(this.swapSettleMs);
      live = await this.readRecovery();
    }
    const isWaiting = this.isFreshWaiting(wraps);
    const isOld = isSameBytes(live, wraps.old);
    if (isOld && isWaiting) return { works: 'old', newKey: 'waiting' };
    if (typed ? await this.opens(typed, live) : isOneOf(wraps.fresh, live)) return { works: 'new' };
    if (isOld) return { works: 'old', newKey: wraps.isStored ? 'removed' : 'not-stored' };
    return { works: 'another', isNewKeyWaiting: isWaiting };
  }

  /** Whether the typed key gives the vault key. Throws when that can't be told. */
  private async opens(
    { key, identity, opened }: TypedRecoveryKey,
    bytes: Uint8Array,
  ): Promise<boolean> {
    if (opened && isSameBytes(opened, bytes)) return true;
    try {
      return (await this.options.crypto.unwrapWithPassphrase(key, bytes)) === identity;
    } catch (error) {
      if (errorMessage(error).startsWith(WRONG_PASSPHRASE)) return false;
      throw error;
    }
  }

  /** Reads the recovery wraps from the server, and returns the one in place. */
  private async readRecovery(): Promise<Uint8Array> {
    await this.pullRecovery();
    const current = this.slotFiles[RECOVERY_KEY];
    if (!current) throw new Error(NO_RECOVERY_FILE);
    return current.bytes;
  }

  private isFreshWaiting({ fresh }: RecoveryWraps): boolean {
    return this.unfinishedRecovery().some(([, { bytes }]) => isOneOf(fresh, bytes));
  }

  /**
   * Puts a first recovery key in place, in one write the server takes only while there is none.
   * Its wrap is opened with what was typed before it is sent, and again as the server has it.
   */
  private async createRecovery(
    replacement: RecoveryReplacement,
    typed: TypedRecoveryKey,
  ): Promise<RecoveryOutcome> {
    const { wraps, waiting = [] } = replacement;
    // What a failure left is in the outcome.
    await this.putFirst(replacement, typed).catch(() => undefined);
    const outcome = await this.whichWorks(wraps, typed);
    if (outcome.works === 'new') {
      // One left over would go on opening the vault beside this one.
      await this.removeWaiting((key) => waiting.includes(key)).catch(() => undefined);
    }
    return outcome;
  }

  private async putFirst(replacement: RecoveryReplacement, typed: TypedRecoveryKey) {
    const { crypto, storage } = this.options;
    const { wraps } = replacement;
    if (!replacement.made) {
      const bytes = await crypto.wrapWithPassphrase(typed.key, typed.identity, this.recoveryLogN);
      if (!(await this.opens(typed, bytes))) throw new Error('The new wrap doesn’t open.');
      replacement.made = { key: RECOVERY_KEY, bytes };
      wraps.fresh.push(bytes);
    }
    if (this.requireWritable().identity !== typed.identity) throw new LockedError();
    await storage.put(replacement.made.key, replacement.made.bytes);
  }

  private async replaceRecovery(
    replacement: RecoveryReplacement,
    { key, identity }: TypedRecoveryKey,
  ): Promise<RecoveryOutcome> {
    const { newKey, wraps } = replacement;
    const typed: TypedRecoveryKey = { key, identity };
    if (newKey === undefined) {
      typed.opened = await this.openedBy(typed, wraps.fresh);
      if (!typed.opened) return this.finishWithOther(wraps, typed);
    }
    // What a failure left is in the outcome.
    await this.putInPlace(replacement, typed).catch(() => undefined);
    const outcome = await this.whichWorks(wraps, typed);
    const { made } = replacement;
    const isMadeWaiting = 'isNewKeyWaiting' in outcome && outcome.isNewKeyWaiting;
    if (!isMadeWaiting || !made) return outcome;
    // Another key won, so this one mustn't stay a way in that nobody expects.
    await this.removeWaiting((name) => name === made.key).catch(() => undefined);
    return this.whichWorks(wraps, typed);
  }

  /** What was typed opens none of the new wraps. It may be a key put in place meanwhile. */
  private async finishWithOther(
    wraps: RecoveryWraps,
    typed: TypedRecoveryKey,
  ): Promise<RecoveryOutcome> {
    const { works } = await this.whichWorks(wraps);
    const outcome = works === 'another' ? await this.whichWorks(wraps, typed) : undefined;
    if (outcome?.works === 'new') return outcome;
    throw new NotNewRecoveryKeyError();
  }

  private async openedBy(
    typed: TypedRecoveryKey,
    wraps: Uint8Array[],
  ): Promise<Uint8Array | undefined> {
    for (const bytes of wraps) {
      // oxlint-disable-next-line no-await-in-loop -- stops at the first, and there is mostly one
      if (await this.opens(typed, bytes)) return bytes;
    }
    return undefined;
  }

  /**
   * Stores the new wrap, proves it opens, then puts it in place. Until that last step the
   * old wrap is untouched. Every step can be done again, so a retry goes on where it stopped.
   * Stops when it finds that another device was first; `whichWorks` says how it ended.
   */
  private async putInPlace(
    replacement: RecoveryReplacement,
    typed: TypedRecoveryKey,
  ): Promise<void> {
    const { storage } = this.options;
    const { newKey, wraps } = replacement;
    if (newKey !== undefined && !replacement.made) {
      const { crypto } = this.options;
      const bytes = await crypto.wrapWithPassphrase(newKey, typed.identity, this.recoveryLogN);
      replacement.made = { key: waitingRecoveryKey(newId()), bytes };
      wraps.fresh.push(bytes);
    }
    const fresh = replacement.made?.bytes ?? typed.opened;
    const live = await this.readRecovery();
    // In place since an earlier try, with only the copies to remove.
    if (fresh && isSameBytes(live, fresh)) return this.removeWaiting(() => true);
    if (!isSameBytes(live, wraps.old)) return undefined;
    const wrap = await this.storedWrap(replacement, fresh);
    if (!wrap) return undefined;
    if (!(await this.opensStored(wrap, typed))) {
      wraps.isStored = false;
      return this.removeWaiting((key) => key === wrap.key);
    }
    typed.opened = wrap.bytes;
    // Any other one waiting would go on opening the vault after this one is in place.
    await this.removeWaiting((key) => key !== wrap.key);
    if (this.requireWritable().identity !== typed.identity) throw new LockedError();
    const [sha256, replaces] = await Promise.all([sha256Hex(wrap.bytes), sha256Hex(live)]);
    return storage.replaceRecovery({ from: wrap.key, sha256, replaces });
  }

  /** The waiting wrap with the bytes of `fresh`, stored now if it never was. */
  private async storedWrap(
    { made, wraps }: RecoveryReplacement,
    fresh: Uint8Array | undefined,
  ): Promise<RecoveryWrap | undefined> {
    const waiting = this.unfinishedRecovery().find(([, file]) => isSameBytes(file.bytes, fresh));
    if (waiting) return { key: waiting[0], bytes: waiting[1].bytes };
    // Stored before and gone now: another device undid it.
    if (!made || wraps.isStored) return undefined;
    const uploaded = await this.options.storage
      .put(made.key, made.bytes)
      .catch((error: unknown) => {
        // An earlier try stored it and lost the answer.
        if (error instanceof ConflictError) return undefined;
        throw error;
      });
    wraps.isStored = true;
    this.waitingRecovery = {
      ...this.waitingRecovery,
      [made.key]: { bytes: made.bytes, uploaded: uploaded ?? this.now() },
    };
    return made;
  }

  /** Whether the stored wrap, fetched back, has the same bytes and opens with what was typed. */
  private async opensStored({ key, bytes }: RecoveryWrap, typed: TypedRecoveryKey) {
    const stored = await this.options.storage.get(key);
    return isSameBytes(stored, bytes) && this.opens({ ...typed, opened: undefined }, stored);
  }

  private async removeWaiting(isUnwanted: (key: string) => boolean): Promise<void> {
    for (const key of Object.keys(this.waitingRecovery).filter(isUnwanted)) {
      // oxlint-disable-next-line no-await-in-loop -- usually none, at most a few
      await this.options.storage.delete(key);
      const { [key]: _removed, ...rest } = this.waitingRecovery;
      this.waitingRecovery = rest;
    }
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
