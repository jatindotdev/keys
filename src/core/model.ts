/**
 * The vault as the app holds it once unlocked. It's stored as one JSON document,
 * encrypted with the vault key, in `vault/<n>.age` (see `shared/objects.ts`).
 *
 * Every credential keeps all its versions, newest last. A version is never
 * changed after it's written; an edit appends a new one whose `parents` names the
 * version it was made from. Two devices editing the same credential from the same
 * parent leave two heads, which the app shows as "Edited in two places" until one
 * is picked (`src/core/merge.ts`).
 *
 * Attached files live outside the document, each in its own encrypted object
 * (`files/<id>.age`), so the document stays small and old versions keep pointing
 * at the files they had.
 */

/** Bumped only for a change old builds can't read. */
export const VAULT_FORMAT = 1;

export interface VaultDoc {
  format: typeof VAULT_FORMAT;
  /** Random, made once at setup. */
  vaultId: string;
  /** When this document was saved, ISO 8601. */
  savedAt: string;
  credentials: Record<string, Credential>;
  projects: Project[];
  customKinds: CustomKind[];
  /** Names for the unlock slots (passkeys), kept inside the encryption. */
  slots: SlotInfo[];
  settings: VaultSettings;
}

export interface Credential {
  id: string;
  /** Oldest first. The current state is the newest head (`src/core/merge.ts`). */
  versions: CredentialVersion[];
}

export interface CredentialVersion {
  versionId: string;
  /** The version(s) this one was made from; empty for the first. */
  parents: string[];
  createdAt: string;
  /** A deletion is a version too, so history and undo keep working. */
  deleted?: boolean;
  /** A shape id from the catalog (`src/core/kinds`) or `custom:<id>`. */
  kind: string;
  name: string;
  /** A provider id from the catalog, and the credential within it. */
  provider?: string;
  providerCredential?: string;
  /** A project id from `VaultDoc.projects`. */
  project?: string;
  environment?: Environment;
  labels: string[];
  notes: string;
  /** Field key to value. Which fields are secret comes from the kind. */
  fields: Record<string, string>;
  /** File name to the encrypted object that holds it. */
  files: Record<string, FileRef>;
  expiresAt?: string;
  expiresSource?: ExpiresSource;
  /** Field key (or `@file:<name>`) to env var name, where it differs from the defaults. */
  env: Record<string, string>;
  /** Days between rotation reminders. */
  rotateEveryDays?: number;
  /** Where an imported credential came from (a file name), for the import log. */
  importedFrom?: string;
}

export interface FileRef {
  /** The object id: `files/<id>.age`. */
  id: string;
  /** Plaintext size in bytes. */
  size: number;
  /** A MIME type when known. */
  type?: string;
}

export type Environment = 'production' | 'staging' | 'development' | 'test';

export const ENVIRONMENTS: readonly Environment[] = [
  'production',
  'staging',
  'development',
  'test',
];

/** Where an expiry date came from: set by hand, or read from the credential itself. */
export type ExpiresSource = 'manual' | 'certificate' | 'jwt' | 'ssh-cert' | 'gpg';

export interface Project {
  id: string;
  name: string;
  /** A hue in degrees for the project's dot, so projects tell apart at a glance. */
  hue: number;
}

export interface CustomKind {
  id: string;
  name: string;
  fields: { key: string; label: string; secret: boolean }[];
}

export interface SlotInfo {
  /** Matches the object `keys/<slotId>.age`. */
  slotId: string;
  type: 'passkey' | 'recovery';
  label: string;
  createdAt: string;
}

export interface VaultSettings {
  /** Lock after this many minutes without input. */
  autoLockMinutes: number;
  /** Clear a copied value from the clipboard after this many seconds (best effort). */
  clipboardClearSeconds: number;
  /** Warn this many days before something expires. */
  expiryWarningDays: number;
}

export const DEFAULT_SETTINGS: VaultSettings = {
  autoLockMinutes: 15,
  clipboardClearSeconds: 30,
  expiryWarningDays: 30,
};

/** A random id: 26 lowercase Crockford base32 characters from 128 random bits. */
export function newId(): string {
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz';
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

export function emptyVault(): VaultDoc {
  return {
    format: VAULT_FORMAT,
    vaultId: newId(),
    savedAt: new Date().toISOString(),
    credentials: {},
    projects: [],
    customKinds: [],
    slots: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}
