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

import { VAULT_FORMAT } from '../../shared/version';

/**
 * `VAULT_FORMAT` (defined in `shared/version.ts`, so the Worker can report it):
 * bumped only for a change old builds can't read or would lose data in.
 *
 * - **1**: credentials carried one `project` and free-text `labels`.
 * - **2** (2026-12-04): both became `tags` (ids into `VaultDoc.tags`). A build that
 *   reads format 1 would drop every tag on its next save, so format 2 makes it stop
 *   with "saved by a newer version of Keys" instead (`decodeVault` in
 *   `src/vault/session.ts`). Format 1 documents are upgraded in memory on read
 *   (`upgradeVault` in `src/core/migrate.ts`), history included; saving writes
 *   only the format 2 shape.
 *
 * The rule for a future change: if a build that doesn't know a field would drop it
 * when it saves, bump the format and add an upgrade step. Optional fields an older
 * build may safely ignore don't need a bump, because a save rewrites the whole
 * document and an older build keeps only what it knows.
 */
export { VAULT_FORMAT };

export interface VaultDoc {
  format: typeof VAULT_FORMAT;
  /** Random, made once at setup. */
  vaultId: string;
  /** When this document was saved, ISO 8601. */
  savedAt: string;
  credentials: Record<string, Credential>;
  /** Tags in the person's order: the sidebar, pickers and settings list them this way. */
  tags: Tag[];
  customKinds: CustomKind[];
  /** Names for the unlock slots (passkeys, CLIs, recovery), kept inside the encryption. */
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
  /**
   * Tag ids from `VaultDoc.tags`, in the order they were added. An id whose tag was
   * deleted is ignored when shown (history still names it "a deleted tag").
   * Environment is not a tag: it drives `.env` export and the production warning.
   */
  tags: string[];
  environment?: Environment;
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

/**
 * The 12 tag colours, also used for kind glyphs. Each is a set of CSS variables in
 * `src/styles/index.css` (`--keys-tag-<colour>-tint`, `-fg`, `-dot`). Ids are stored,
 * so they're permanent; a colour this build doesn't know shows as `slate`.
 */
export const TAG_COLOURS = [
  'lime',
  'green',
  'emerald',
  'teal',
  'cyan',
  'sky',
  'blue',
  'indigo',
  'violet',
  'purple',
  'magenta',
  'slate',
] as const;

export type TagColour = (typeof TAG_COLOURS)[number];

export function isTagColour(value: unknown): value is TagColour {
  return typeof value === 'string' && (TAG_COLOURS as readonly string[]).includes(value);
}

/**
 * A tag: a folder that a credential can be in alongside others. Projects and
 * labels both became tags in format 2.
 */
export interface Tag {
  id: string;
  name: string;
  /** An id from `TAG_ICONS` (`src/features/tags/tag-icons.ts`); unknown ids draw the default. */
  icon: string;
  colour: TagColour;
}

export interface CustomKind {
  id: string;
  name: string;
  fields: { key: string; label: string; secret: boolean }[];
}

/**
 * An unlock slot's name and kind. `cli` is the Keys CLI's Secure Enclave key on
 * one Mac. Older builds keep slot types they don't know when they save
 * (`upgradeVault` copies `slots` as is) and list passkeys only, so a new type
 * needs no format bump.
 */
export interface SlotInfo {
  /** Matches the object `keys/<slotId>.age`. */
  slotId: string;
  type: SlotType;
  label: string;
  createdAt: string;
}

export type SlotType = 'passkey' | 'recovery' | 'cli';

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
    tags: [],
    customKinds: [],
    slots: [],
    settings: { ...DEFAULT_SETTINGS },
  };
}
