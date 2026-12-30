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
 *
 * The Worker creates objects and never overwrites them. The one exception is
 * a signed-in person deleting an unlock slot, so a removed passkey or CLI stops
 * working; a service token can't, and the recovery slot and everything else can't be
 * deleted through the API.
 */

export const VAULT_PREFIX = 'vault/';
export const FILES_PREFIX = 'files/';
export const KEYS_PREFIX = 'keys/';
export const RECOVERY_KEY = 'keys/recovery.age';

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

/** Whether the API may create an object with this name. */
export function isWritableKey(key: string): boolean {
  const version = vaultVersion(key);
  if (version !== undefined) return version >= FIRST_VAULT_VERSION;
  return FILE_RE.test(key) || SLOT_RE.test(key) || key === RECOVERY_KEY;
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

/** Whether the API may delete this object: unlock slots (passkeys and CLIs) only. */
export function isDeletableKey(key: string): boolean {
  return SLOT_RE.test(key);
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
  | 'too-large'
  | 'unauthorized';
