/**
 * The objects Keys stores in R2, shared by the app and the Worker. Every object is
 * an age file, and nothing in a name says what's inside.
 *
 * - `vault/<n>.age`: the whole vault document, version n (8 digits, zero padded so
 *   names sort by number). The highest n is current. Older ones are kept forever.
 * - `files/<id>.age`: one attached file.
 * - `keys/<slotId>.age`: the vault key, wrapped for one unlock slot: a
 *   passkey, or the CLI's Secure Enclave key on one Mac.
 * - `keys/recovery.age`: the vault key, wrapped with the recovery key (age's
 *   scrypt passphrase mode), so the `age` tool alone can open it.
 *
 * The Worker creates objects and never overwrites them. The one exception is
 * deleting an unlock slot, so a removed passkey or CLI stops working; the recovery slot
 * and everything else can't be deleted through the API.
 */

export const VAULT_PREFIX = 'vault/';
export const FILES_PREFIX = 'files/';
export const KEYS_PREFIX = 'keys/';
export const RECOVERY_KEY = 'keys/recovery.age';

/** Digits in a vault version's name. */
const VERSION_DIGITS = 8;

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
  return VAULT_RE.test(key) || FILE_RE.test(key) || SLOT_RE.test(key) || key === RECOVERY_KEY;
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
export type ApiError = 'exists' | 'not-found' | 'bad-key' | 'too-large' | 'unauthorized';
