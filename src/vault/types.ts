import type { SlotType, VaultDoc } from '@/core/model';

/**
 * What the UI sees of the vault session. The implementation (`session.ts`) holds
 * the vault key in memory only while unlocked, keeps the latest encrypted vault in
 * IndexedDB for offline reading, and saves through the Worker with create-only
 * writes, re-applying edits when another device saved first.
 */

export type SessionStatus =
  /** Reading what's stored (cache and server). */
  | { kind: 'loading' }
  /** No vault exists yet: show setup. */
  | { kind: 'empty' }
  /** A vault exists and is locked. `slots` says which unlock methods exist. */
  | { kind: 'locked'; passkeys: number; hasRecovery: boolean }
  | { kind: 'unlocked' }
  /** Storage couldn't be reached and nothing is cached. */
  | { kind: 'unavailable'; message: string };

export type SyncState =
  | { kind: 'idle'; savedAt?: string }
  | { kind: 'saving' }
  /** Offline: reading works from the cache, edits are refused. */
  | { kind: 'offline' }
  | { kind: 'error'; message: string };

export interface SessionSnapshot {
  status: SessionStatus;
  /** Present only while unlocked. */
  vault?: VaultDoc;
  /** The current vault version number (`vault/<n>.age`). */
  version?: number;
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
