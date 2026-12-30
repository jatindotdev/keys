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
   * absent when none of the `tried` copies below it does.
   */
  | { kind: 'damaged'; damaged: CopyInfo; older?: CopyInfo; tried: number }
  /**
   * The server's newest copy is an older number than this device has seen (`older`), or
   * the same number with other bytes (`changed`).
   */
  | { kind: 'went-back'; change: WentBack; seen: number; server: CopyInfo };

/** Why the open vault can't be changed. `shown` is the copy on screen. */
export type ReadOnly =
  | { reason: 'damaged'; damaged: CopyInfo; shown: CopyInfo }
  | {
      reason: 'went-back';
      change: WentBack;
      seen: number;
      server: CopyInfo;
      shown: CopyInfo;
    };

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
   * Saves the older copy on screen as the newest one, on top of the damaged copy, which
   * stays stored. Changes saved after the copy on screen are not in it.
   */
  makeNewest(): Promise<void>;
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
  /** Deletes a passkey or CLI slot. Refuses to remove the last passkey. */
  removeSlot(slotId: string): Promise<void>;

  /** The whole bucket as one download: every object, still encrypted. */
  exportBackup(): Promise<Blob>;

  /** Checks the server for a newer version (on focus, on an interval). */
  refresh(): Promise<void>;
}
