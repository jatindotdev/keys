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
  sync: SyncState;
}

/** Setup's result: the recovery key, shown once, to print and type back. */
export interface SetupResult {
  recoveryKey: string;
}

export interface VaultSession {
  getSnapshot(): SessionSnapshot;
  subscribe(listener: () => void): () => void;

  /**
   * Creates the vault: a vault key, a first passkey and the recovery key. Two
   * passkey prompts: create the passkey, then use it once to wrap the vault key.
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

  /** The whole bucket as one download: every object, still encrypted. */
  exportBackup(): Promise<Blob>;

  /** Checks the server for a newer version (on focus, on an interval). */
  refresh(): Promise<void>;
}
