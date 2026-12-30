import type { SlotType, VaultDoc } from '@/core/model';

import type { WentBack } from './seen';

/**
 * What the UI sees of the vault session. The implementation (`session.ts`) holds
 * the vault key in memory only while unlocked, keeps no
 * copy of the vault on the device, and saves through the Worker with create-only
 * writes, re-applying edits when another device saved first.
 */

/** One stored copy of the vault (`vault/<n>.age`) and when it was saved. */
export interface CopyInfo {
  version: number;
  savedAt: string;
}

/**
 * What the person has to settle before the vault opens. Asked only after a passkey or the
 * recovery key opened the vault key, so nobody else can answer it.
 */
export type OpenQuestion =
  /**
   * The newest copy doesn't decrypt or parse. `older` is the newest one that does, or
   * absent when none of the `tried` copies below it does. `untried` counts the ones below
   * those, which `lookFurther` tries.
   */
  | { kind: 'damaged'; damaged: CopyInfo; older?: CopyInfo; tried: number; untried: number }
  /**
   * The server's newest copy is an older number than this device has seen (`older`), or
   * the same number with other bytes (`changed`).
   */
  | { kind: 'went-back'; change: WentBack; seen: number; server: CopyInfo };

/**
 * Why the open vault can't be changed. `shown` is the copy on screen. `untried` counts
 * copies between it and the damaged one that weren't tried yet: one of them may open and
 * hold newer changes, so `makeNewest` refuses until `lookFurther` has tried them.
 */
export type ReadOnly =
  | { reason: 'damaged'; damaged: CopyInfo; shown: CopyInfo; untried: number }
  | {
      reason: 'went-back';
      change: WentBack;
      seen: number;
      server: CopyInfo;
      shown: CopyInfo;
    };

/**
 * A way to unlock that is on the server but not in the open vault's list, so it has no name:
 * an older copy was made the newest, or a save failed half way. It may still unlock Keys.
 */
export interface UnknownSlot {
  slotId: string;
  type: Exclude<SlotType, 'recovery'>;
  /** When the server stored it. */
  uploaded: string;
}

/** The recovery key as Settings shows it. */
export interface RecoveryInfo {
  /** When the recovery key in place was made. */
  madeAt: string;
  /**
   * Set when a new recovery key was stored but never took the old one's place: when that
   * was. Both keys open the vault until it's finished or undone.
   */
  unfinishedSince?: string;
  /**
   * Set while a replacement was tried and the server couldn't be read afterwards, so neither
   * the date nor `unfinishedSince` may be true. `checkRecovery` finds out.
   */
  isUnchecked?: true;
  /** Set when the vault has no record of this key, so it may never have been shown. */
  isUnrecorded?: true;
}

/** Why Settings has no recovery key to show. */
export type NoRecovery =
  /**
   * The server listed its files and there is none. `waitingSince` is set when a new key's file
   * is there that was to replace it: when it was stored. That key opens the vault meanwhile.
   */
  | { kind: 'none'; waitingSince?: string }
  /** The server couldn't be read. `isShown` when a first key was shown, which may be in place. */
  | { kind: 'unchecked'; isShown: boolean };

/**
 * Which recovery key works, read from the server after everything else was done. What the UI
 * says about a recovery key comes from this and nothing else (`recovery-ending.ts`).
 */
export type RecoveryOutcome =
  /** The new key. When it was typed, what was typed opened the file in place. */
  | { works: 'new' }
  /**
   * The key from before. The new one is `waiting`, so it opens Keys as well; or was stored and
   * then `removed`; or was `not-stored`.
   */
  | { works: 'old'; newKey: 'waiting' | 'removed' | 'not-stored' }
  /** Neither. What was typed doesn't open the file in place. */
  | { works: 'another'; isNewKeyWaiting: boolean }
  /** The server couldn't be read, so either may work. */
  | { works: 'unknown' }
  | FirstRecoveryOutcome;

/** The same for a first recovery key, made while there was none. */
export interface FirstRecoveryOutcome {
  isFirst: true;
  /** `another`: a key made elsewhere is in place. `none`: there still is no recovery key. */
  works: 'new' | 'none' | 'another' | 'unknown';
}

export type SessionStatus =
  /** Reading what's stored on the server. */
  | { kind: 'loading' }
  /** No vault exists yet: show setup. */
  | { kind: 'empty' }
  /** A vault exists and is locked. `slots` says which unlock methods exist. */
  | { kind: 'locked'; passkeys: number; hasRecovery: boolean; question?: OpenQuestion }
  | { kind: 'unlocked' }
  /** The server couldn't be reached. */
  | { kind: 'unavailable'; message: string };

export type SyncState =
  | { kind: 'idle'; savedAt?: string }
  | { kind: 'saving' }
  | { kind: 'error'; message: string };

export interface SessionSnapshot {
  status: SessionStatus;
  /** Present only while unlocked. */
  vault?: VaultDoc;
  /** The current vault version number (`vault/<n>.age`). */
  version?: number;
  /** Set while the open vault can only be read. Every change throws `ReadOnlyError`. */
  readOnly?: ReadOnly;
  /** Slot files with no record in the open vault, oldest first. Present only while unlocked. */
  unknownSlots?: UnknownSlot[];
  /** Present only while unlocked, and when the server has a recovery wrap. */
  recovery?: RecoveryInfo;
  /** Present only while unlocked, and when `recovery` isn't. */
  noRecovery?: NoRecovery;
  sync: SyncState;
}

/** A new recovery key, shown once, to print and type back. */
export interface SetupResult {
  recoveryKey: string;
}

export interface VaultSession {
  getSnapshot(): SessionSnapshot;
  subscribe(listener: () => void): () => void;

  /**
   * Creates the vault: a vault key, a first passkey and the recovery key. Two
   * passkey prompts: create the passkey, then use it once to wrap the vault key.
   * Throws `NoRecoveryKeyError` when the vault is made and open but its recovery key isn't.
   */
  setup(passkeyLabel: string): Promise<SetupResult>;
  /**
   * Asks for a passkey (WebAuthn PRF) and unlocks. One prompt on a device that
   * has used the passkey before; on a new device, two when the passkey picked
   * isn't the first slot.
   */
  unlockWithPasskey(): Promise<void>;
  /** Unlocks with the recovery key (slow on purpose: scrypt). */
  unlockWithRecovery(recoveryKey: string): Promise<void>;
  /**
   * Yes to the locked status's `question`: opens the older copy read only, or accepts what
   * the server has now and goes on opening (which may ask the other question).
   */
  openAnyway(): Promise<void>;
  /** No to the question: forgets the vault key and stays locked. */
  cancelOpening(): void;
  /**
   * Tries the next older copies, `MAX_LOOK_BACK` at a time, when the ones tried so far don't
   * open: for the locked status's question, or for the copies between the open one and a
   * damaged newest. The answer is in the question, or in `readOnly`.
   */
  lookFurther(): Promise<void>;
  /**
   * Saves the older copy on screen as the newest one, on top of the damaged copy, which
   * stays stored. Changes saved after the copy on screen are not in it. Reads the damaged
   * copy once more first: when it opens after all, saves nothing, shows it and returns
   * `opened`.
   */
  makeNewest(): Promise<'saved' | 'opened'>;
  /** Forgets the vault key and the decrypted vault. */
  lock(): void;
  /**
   * Closes an open passkey prompt (setup, unlock, add passkey). The pending call
   * rejects with `PasskeyCancelledError` (`passkeys.ts`). Prompts also close by
   * themselves after `PASSKEY_TIMEOUT_MS`.
   */
  cancelPasskey(): void;

  /**
   * Applies `change` to a copy of the vault and saves it as the next version. When
   * another device saved first, the change is re-applied on top of theirs; a
   * credential edited in both places keeps both versions (two heads).
   */
  save(change: (draft: VaultDoc) => void): Promise<void>;

  /** Encrypts and stores a file; returns its object id for a `FileRef`. */
  putFile(bytes: Uint8Array): Promise<string>;
  /** Fetches and decrypts a stored file. */
  readFile(id: string): Promise<Uint8Array>;

  /** Adds a passkey slot for the current vault key. */
  addPasskey(label: string): Promise<void>;
  /**
   * Stores a new unlock slot (`keys/<slotId>.age`) made by `wrap` from the vault
   * identity, and names it in the vault. The CLI adds its Secure Enclave slot so.
   */
  addSlot(
    slot: { slotId: string; type: Exclude<SlotType, 'recovery'>; label: string },
    wrap: (identity: string) => Promise<Uint8Array>,
  ): Promise<void>;
  /** Deletes a passkey or CLI slot, an unknown one too. Refuses to remove the last passkey. */
  removeSlot(slotId: string): Promise<void>;

  /**
   * Starts replacing the recovery key: asks for a passkey again, then makes a new key.
   * Nothing is stored yet, so the old key goes on working and leaving changes nothing.
   */
  startRecoveryReplacement(): Promise<SetupResult>;
  /**
   * Starts making a recovery key for a vault that has none (`NoRecovery`), the same way.
   * `finishRecoveryReplacement` and `cancelRecoveryReplacement` go on with it.
   */
  startFirstRecovery(): Promise<SetupResult>;
  /**
   * Goes on with an unfinished replacement (`RecoveryInfo.unfinishedSince`), after a passkey.
   * `since` is the `unfinishedSince` the person's page was opened for, which may be gone by now.
   * Returns how it ended when another device finished or undid it meanwhile.
   */
  resumeRecoveryReplacement(since: string | undefined): Promise<RecoveryOutcome | undefined>;
  /**
   * Finishes with the new key as the person typed it: stores its wrap beside the old one,
   * fetches it back and opens it, and only then puts it in the old one's place. May be called
   * again with the same key after any error, and unless it is over: the new key works, was
   * removed elsewhere, or another took its place. Throws `NotNewRecoveryKeyError` when what
   * was typed isn't the new key. A first recovery key goes straight in place, only while
   * there is none.
   */
  finishRecoveryReplacement(typed: string): Promise<RecoveryOutcome>;
  /** Forgets the new key of a started replacement. What's stored stays. */
  cancelRecoveryReplacement(): void;
  /**
   * Removes an unfinished new recovery key, after a passkey, unless it is in place by then.
   * `since` as in `resumeRecoveryReplacement`.
   */
  undoRecoveryReplacement(since: string | undefined): Promise<RecoveryOutcome>;
  /**
   * How a replacement ended that a lock or a lost connection cut short: which key works.
   * Undefined when there is none.
   */
  checkRecovery(): Promise<RecoveryOutcome | undefined>;

  /** The whole bucket as one download: every object, still encrypted. */
  exportBackup(): Promise<Blob>;

  /** Checks the server for a newer version (on focus, on an interval). */
  refresh(): Promise<void>;
}
