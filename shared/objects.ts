/**
 * The objects Keys stores in R2, shared by the app and the Worker. Every object is
 * an age file, and nothing in a name says what's inside.
 *
 * - `vault/<n>.age`: the whole vault document, version n (8 digits, zero padded so
 *   names sort by number). The highest n is current. Older ones are kept forever.
 *   Setup writes version 1; every later version n may be created only once
 *   version n-1 exists, so the numbers have no gaps.
 * - `files/<id>.age`: one attached file.
 * - `keys/<slotId>.age`: the vault key, wrapped for one unlock slot: a
 *   passkey, or the CLI's Secure Enclave key on one Mac.
 * - `keys/recovery.age`: the vault key, wrapped with the recovery key (age's
 *   scrypt passphrase mode), so the `age` tool alone can open it.
 * - `recovery/<id>.age`: the vault key wrapped with a new recovery key, waiting to take
 *   the place of `keys/recovery.age`. Usually there is none. It has its own prefix because
 *   builds that don't know it would take a file under `keys/` for a passkey.
 * - `retired/<time>-<sha256 prefix>.age`: a recovery wrap that was replaced, kept for
 *   `RETIRED_DAYS` so the bucket's owner can put it back by hand. No API route lists,
 *   reads, writes or deletes these.
 *
 * The Worker creates objects and never overwrites them, with two exceptions, both only for
 * a signed-in person and never for a service token:
 * - deleting an unlock slot, so a removed passkey or CLI stops working, or a waiting
 *   recovery wrap;
 * - putting a waiting recovery wrap in the place of `keys/recovery.age` (`RECOVERY_PATH`).
 *
 * `keys/recovery.age` can't be deleted, and neither can vault versions and files. Setup
 * creates it, or Settings does when setup couldn't: like every object, only while there is none.
 */

export const VAULT_PREFIX = 'vault/';
export const FILES_PREFIX = 'files/';
export const KEYS_PREFIX = 'keys/';
export const RECOVERY_KEY = 'keys/recovery.age';
export const WAITING_RECOVERY_PREFIX = 'recovery/';
export const RETIRED_PREFIX = 'retired/';
/** How many days the Worker keeps a replaced recovery wrap. */
export const RETIRED_DAYS = 7;
/** Hex characters of the SHA-256 in a retired wrap's name. */
const RETIRED_SHA256_CHARS = 16;
/** The end of a retired wrap's name that says which wrap it is. */
export const RETIRED_ENDING_CHARS = RETIRED_SHA256_CHARS + '.age'.length;
/** The largest recovery wrap the Worker takes. A real one is a few hundred bytes. */
export const MAX_RECOVERY_WRAP_BYTES = 4096;
/** `PUT` here with a `RecoverySwap` puts a waiting recovery wrap in place. */
export const RECOVERY_PATH = '/api/recovery';

/** Digits in a vault version's name. */
const VERSION_DIGITS = 8;

/** The vault version setup writes. It is the only one that needs no previous version. */
export const FIRST_VAULT_VERSION = 1;

/** The largest object the API accepts: a vault document or one attached file. */
export const MAX_OBJECT_BYTES = 25 * 1024 * 1024;

const ID = '[0-9a-hjkmnp-tv-z]{26}';
const VAULT_RE = new RegExp(`^vault/\\d{${VERSION_DIGITS}}\\.age$`);
const FILE_RE = new RegExp(`^files/${ID}\\.age$`);
const SLOT_RE = new RegExp(`^keys/${ID}\\.age$`);
const WAITING_RECOVERY_RE = new RegExp(`^recovery/${ID}\\.age$`);
const SHA256_RE = /^[0-9a-f]{64}$/;

export function vaultKey(version: number): string {
  return `${VAULT_PREFIX}${String(version).padStart(VERSION_DIGITS, '0')}.age`;
}

/** The version number in a vault object's name, or undefined for any other name. */
export function vaultVersion(key: string): number | undefined {
  return VAULT_RE.test(key) ? Number(key.slice(VAULT_PREFIX.length, -'.age'.length)) : undefined;
}

export function fileKey(id: string): string {
  return `${FILES_PREFIX}${id}.age`;
}

export function slotKey(slotId: string): string {
  return `${KEYS_PREFIX}${slotId}.age`;
}

export function waitingRecoveryKey(id: string): string {
  return `${WAITING_RECOVERY_PREFIX}${id}.age`;
}

/** Whether this is a recovery wrap waiting to be put in place. */
export function isWaitingRecoveryKey(key: string): boolean {
  return WAITING_RECOVERY_RE.test(key);
}

/** The name a replaced recovery wrap is kept under. */
export function retiredKey(at: Date, sha256: string): string {
  const time = at.toISOString().replaceAll(':', '-');
  return `${RETIRED_PREFIX}${time}-${sha256.slice(0, RETIRED_SHA256_CHARS)}.age`;
}

/** Whether the API must act as if this object doesn't exist: a replaced recovery wrap. */
export function isHiddenKey(key: string): boolean {
  return key.startsWith(RETIRED_PREFIX);
}

/** Whether only a signed-in person may create this object: the recovery wraps. */
export function isPersonOnlyKey(key: string): boolean {
  return key === RECOVERY_KEY || isWaitingRecoveryKey(key);
}

/** Whether the API may create an object with this name. */
export function isWritableKey(key: string): boolean {
  const version = vaultVersion(key);
  if (version !== undefined) return version >= FIRST_VAULT_VERSION;
  return FILE_RE.test(key) || SLOT_RE.test(key) || isPersonOnlyKey(key);
}

/**
 * The vault version that must exist before `key` may be created: `vault/<n-1>.age`.
 * Undefined for the first version and for names that aren't vault versions.
 */
export function previousVaultKey(key: string): string | undefined {
  const version = vaultVersion(key);
  if (version === undefined || version <= FIRST_VAULT_VERSION) return undefined;
  return vaultKey(version - 1);
}

/** Whether the API may delete this object: unlock slots and waiting recovery wraps only. */
export function isDeletableKey(key: string): boolean {
  return SLOT_RE.test(key) || isWaitingRecoveryKey(key);
}

/** What `PUT` on `RECOVERY_PATH` takes. The SHA-256s are of the encrypted bytes, in hex. */
export interface RecoverySwap {
  /** The waiting wrap (`recovery/<id>.age`). */
  from: string;
  /** The waiting wrap's bytes, as the browser fetched and opened them. */
  sha256: string;
  /** The `keys/recovery.age` it replaces. The swap is refused when another is there. */
  replaces: string;
}

export function isRecoverySwap(value: unknown): value is RecoverySwap {
  return (
    typeof value === 'object' &&
    value !== null &&
    'from' in value &&
    typeof value.from === 'string' &&
    isWaitingRecoveryKey(value.from) &&
    'sha256' in value &&
    typeof value.sha256 === 'string' &&
    SHA256_RE.test(value.sha256) &&
    'replaces' in value &&
    typeof value.replaces === 'string' &&
    SHA256_RE.test(value.replaces)
  );
}

/** One entry of `GET /api/objects`. */
export interface ObjectInfo {
  key: string;
  size: number;
  uploaded: string;
}

/** Error codes the API returns as `{ error }`. */
export type ApiError =
  | 'exists'
  | 'not-found'
  | 'bad-key'
  /** A service token asked for something only a signed-in person may do. */
  | 'person-only'
  | 'no-previous'
  /** The recovery wrap, waiting or in place, isn't the one the request named. */
  | 'changed'
  /** A recovery wrap that isn't a file encrypted to a passphrase. */
  | 'bad-wrap'
  /** Removing a waiting recovery wrap while there is no other one. */
  | 'last-recovery'
  | 'too-large'
  | 'unauthorized';
