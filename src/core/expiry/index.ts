/**
 * Reads a credential's expiry date from its own contents, for kinds whose expiry rule is `read`
 * or `manual-or-read` (Arca's `docs/kinds.md`, "Reading expiry dates"):
 *
 * | Kind | Source | Read from |
 * |---|---|---|
 * | `tls.certificate` | certificate | every certificate in PEM blocks (fields and files) and DER files; the earliest `notAfter` |
 * | `pkcs12` | certificate | the bundle, opened with `password`: its key entries' chains, or every certificate |
 * | `android.keystore` | certificate | JKS needs no password (a wrong one is still refused); PKCS12 opens with `store_password`; only `key_alias`'s entry when set and present |
 * | `ssh.key` | ssh-cert | the first OpenSSH certificate's `valid before`; "forever" means no expiry |
 * | `gpg.key` | gpg | the primary key's expiry from its self-signatures; none means no expiry |
 * | `token` | jwt | `value`, when it's a JWT (three base64url parts, a header with a string `alg`): `exp` |
 *
 * Nothing verifies signatures or trust: the date is only shown and warned about. No message
 * includes a value, a password or file contents.
 */
import * as pkijs from 'pkijs';

import { kind, kindLabel, readSource } from '../kinds';
import type { CustomKind, ExpiresSource } from '../model';
import {
  base64ToBytes,
  isRecord,
  parseJsonObject,
  pemBlocks,
  Reader,
  stringProp,
  toArrayBuffer,
  utf8,
} from './bytes';
import {
  checkKeystore,
  DER_SEQUENCE,
  jksCertificates,
  keystoreFormat,
  openPkcs12,
  pkcs12Chains,
} from './keystore';

export { checkKeystore, keystoreFormat, type KeystoreCheck, type KeystoreFormat } from './keystore';

export type ExpiryFailure =
  | 'not-readable'
  | 'nothing-found'
  | 'needs-password'
  | 'wrong-password'
  | 'never';

/**
 * A date read from the credential, or why there isn't one. `reason: 'never'` means the credential
 * says it never expires (an SSH certificate valid forever, a GPG key with no expiry): save no
 * date, and don't show it as an error.
 */
export type ExpiryResult =
  | { ok: true; date: Date; source: ExpiresSource }
  | { ok: false; reason: ExpiryFailure; message: string };

const MESSAGES = {
  notReadable: (label: string) =>
    `Keys can’t read an expiry date from ${label}. Give a date instead.`,
  nothingFound: 'Keys couldn’t find an expiry date in this credential. Give a date instead.',
  needsPassword: (field: string) =>
    `Add the ${field} first. Keys needs it to read the expiry date.`,
  wrongPassword: (field: string) =>
    `The ${field} doesn’t open this file, so Keys can’t read the expiry date.`,
  never: 'This credential says it never expires.',
} as const;

/** Field keys the bundle formats are opened with. */
const PKCS12_PASSWORD = 'password';
const KEYSTORE_PASSWORD = 'store_password';
const KEYSTORE_ALIAS = 'key_alias';

class Failure extends Error {
  constructor(
    readonly reason: ExpiryFailure,
    message: string,
  ) {
    super(message);
  }
}

const nothingFound = () => new Failure('nothing-found', MESSAGES.nothingFound);

/** A field's label in sentences ("password", "store password"). */
function fieldLabel(kindId: string, key: string): string {
  return (
    kind(kindId)
      ?.fields.find((x) => x.key === key)
      ?.label.toLowerCase() ?? key.replaceAll('_', ' ')
  );
}

/** Reads the expiry date of a credential of `kindId` from its fields and files, as its kind's rule says. */
export async function readExpiry(
  kindId: string,
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
  custom?: readonly CustomKind[],
): Promise<ExpiryResult> {
  const def = kind(kindId, custom);
  const source = readSource(def);
  if (!def || !source)
    return {
      ok: false,
      reason: 'not-readable',
      message: MESSAGES.notReadable(kindLabel(kindId, custom)),
    };
  try {
    let date: Date | undefined;
    if (def.id === 'pkcs12') date = await pkcs12(fields, files);
    else if (def.id === 'android.keystore') date = await keystore(fields, files);
    else if (source === 'certificate') date = earliest(certificateDates(fields, files));
    else if (source === 'ssh-cert') date = sshCertificate(fields, files);
    else if (source === 'gpg') date = await gpg(fields, files);
    else date = jwtExpiry(def.mainSecret ? fields[def.mainSecret] : undefined);
    if (!date) throw nothingFound();
    return { ok: true, date, source };
  } catch (error) {
    if (error instanceof Failure)
      return { ok: false, reason: error.reason, message: error.message };
    return { ok: false, reason: 'nothing-found', message: MESSAGES.nothingFound };
  }
}

/** Every text a credential holds: field values, then files that are UTF-8. */
function texts(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): string[] {
  const out = Object.values(fields);
  for (const bytes of Object.values(files)) {
    const text = utf8(bytes);
    if (text !== undefined) out.push(text);
  }
  return out;
}

function earliest(dates: Date[]): Date | undefined {
  return dates.reduce<Date | undefined>((min, d) => (!min || d < min ? d : min), undefined);
}

/** A DER certificate's `notAfter`, or undefined when it isn't a certificate. */
export function certificateNotAfter(der: Uint8Array): Date | undefined {
  try {
    return pkijs.Certificate.fromBER(toArrayBuffer(der)).notAfter.value;
  } catch {
    return undefined;
  }
}

function certificateDates(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): Date[] {
  const out: Date[] = [];
  for (const text of texts(fields, files)) {
    for (const der of pemBlocks(text, 'CERTIFICATE')) {
      const d = certificateNotAfter(der);
      if (d) out.push(d);
    }
  }
  for (const bytes of Object.values(files)) {
    if (bytes[0] !== DER_SEQUENCE) continue;
    const d = certificateNotAfter(bytes);
    if (d) out.push(d);
  }
  return out;
}

function password(fields: Readonly<Record<string, string>>, key: string, kindId: string): string {
  const value = fields[key];
  if (!value) throw new Failure('needs-password', MESSAGES.needsPassword(fieldLabel(kindId, key)));
  return value;
}

async function pkcs12Dates(
  bytes: Uint8Array,
  pw: string,
  alias: string | undefined,
  kindId: string,
  key: string,
): Promise<Date[]> {
  const opened = await openPkcs12(bytes, pw);
  if (opened.result === 'wrong-password')
    throw new Failure('wrong-password', MESSAGES.wrongPassword(fieldLabel(kindId, key)));
  if (opened.result === 'unreadable') return [];
  return pkcs12Chains(opened, alias).map((c) => c.notAfter);
}

async function pkcs12(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): Promise<Date | undefined> {
  const bundles = Object.values(files).filter((b) => b[0] === DER_SEQUENCE);
  if (!bundles.length) throw nothingFound();
  const pw = password(fields, PKCS12_PASSWORD, 'pkcs12');
  const dates: Date[] = [];
  for (const bytes of bundles)
    dates.push(...(await pkcs12Dates(bytes, pw, undefined, 'pkcs12', PKCS12_PASSWORD)));
  return earliest(dates);
}

async function keystore(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): Promise<Date | undefined> {
  const alias = fields[KEYSTORE_ALIAS] || undefined;
  const dates: Date[] = [];
  for (const bytes of Object.values(files)) {
    const format = keystoreFormat(bytes);
    if (format === 'JKS' || format === 'JCEKS') {
      const storePassword = fields[KEYSTORE_PASSWORD];
      if (storePassword) {
        const check = await checkKeystore(bytes, storePassword);
        if (check.result === 'wrong-password') {
          throw new Failure(
            'wrong-password',
            MESSAGES.wrongPassword(fieldLabel('android.keystore', KEYSTORE_PASSWORD)),
          );
        }
      }
      const entries = jksCertificates(bytes) ?? [];
      const picked =
        alias !== undefined && entries.some((e) => e.alias === alias) ? alias : undefined;
      for (const entry of entries) {
        if (picked !== undefined && entry.alias !== picked) continue;
        for (const der of entry.certificates) {
          const d = certificateNotAfter(der);
          if (d) dates.push(d);
        }
      }
    } else if (format === 'PKCS12') {
      const pw = password(fields, KEYSTORE_PASSWORD, 'android.keystore');
      dates.push(...(await pkcs12Dates(bytes, pw, alias, 'android.keystore', KEYSTORE_PASSWORD)));
    }
  }
  return earliest(dates);
}

/** Public key fields between an SSH certificate's nonce and serial, per key type (PROTOCOL.certkeys). */
const SSH_CERT_KEY_FIELDS: Readonly<Record<string, number>> = {
  'ssh-rsa-cert-v01@openssh.com': 2,
  'ssh-dss-cert-v01@openssh.com': 4,
  'ssh-ed25519-cert-v01@openssh.com': 1,
  'sk-ssh-ed25519-cert-v01@openssh.com': 2,
  'sk-ecdsa-sha2-nistp256-cert-v01@openssh.com': 3,
};
const SSH_ECDSA_CERT_PREFIX = 'ecdsa-sha2-';
const SSH_ECDSA_KEY_FIELDS = 2;
const SSH_CERT_MARK = '-cert-v01@openssh.com';
/** "Forever" in an SSH certificate: the largest 64-bit value. */
const SSH_FOREVER = 0xffff_ffff_ffff_ffffn;
const MS_PER_SECOND = 1000;
const SSH_SERIAL_BYTES = 8;
const SSH_TYPE_BYTES = 4;

/** An OpenSSH certificate blob's `valid before`; `null` for forever, undefined when unreadable. */
export function sshValidBefore(blob: Uint8Array): Date | null | undefined {
  const r = new Reader(blob);
  const typeBytes = r.sshString();
  if (!typeBytes) return undefined;
  const type = new TextDecoder().decode(typeBytes);
  const keyFields =
    SSH_CERT_KEY_FIELDS[type] ??
    (type.startsWith(SSH_ECDSA_CERT_PREFIX) ? SSH_ECDSA_KEY_FIELDS : undefined);
  if (keyFields === undefined || !r.sshString()) return undefined;
  for (let i = 0; i < keyFields; i++) if (!r.sshString()) return undefined;
  if (!r.take(SSH_SERIAL_BYTES) || !r.take(SSH_TYPE_BYTES) || !r.sshString() || !r.sshString())
    return undefined;
  if (r.u64() === undefined) return undefined;
  const before = r.u64();
  if (before === undefined) return undefined;
  if (before === SSH_FOREVER) return null;
  return new Date(Number(before) * MS_PER_SECOND);
}

function sshCertificate(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): Date | undefined {
  for (const text of texts(fields, files)) {
    for (const line of text.split('\n')) {
      const [type, data] = line.trim().split(/\s+/);
      if (!type?.includes(SSH_CERT_MARK) || !data) continue;
      const blob = base64ToBytes(data);
      if (!blob) continue;
      const before = sshValidBefore(blob);
      if (before === null) throw new Failure('never', MESSAGES.never);
      if (before) return before;
    }
  }
  return undefined;
}

const PGP_ARMOR =
  /-----BEGIN PGP (?:PRIVATE|PUBLIC) KEY BLOCK-----[\s\S]*?-----END PGP (?:PRIVATE|PUBLIC) KEY BLOCK-----/;
/** An OpenPGP packet header always has its top bit set. */
const PGP_PACKET_BIT = 0x80;

/**
 * The primary key's expiry, read with openpgp.js (loaded on demand: it's large). Subkeys aren't
 * read. A key with no expiry says so with `reason: 'never'`.
 */
async function gpg(
  fields: Readonly<Record<string, string>>,
  files: Readonly<Record<string, Uint8Array>>,
): Promise<Date | undefined> {
  const openpgp = await import('openpgp');
  const keys: (() => Promise<{ getExpirationTime(): Promise<Date | number | null> }>)[] = [];
  for (const text of texts(fields, files)) {
    const armored = PGP_ARMOR.exec(text)?.[0];
    if (armored) keys.push(() => openpgp.readKey({ armoredKey: armored }));
  }
  for (const bytes of Object.values(files)) {
    if (utf8(bytes) === undefined && ((bytes[0] ?? 0) & PGP_PACKET_BIT) !== 0) {
      keys.push(() => openpgp.readKey({ binaryKey: bytes }));
    }
  }
  for (const read of keys) {
    try {
      const expires = await (await read()).getExpirationTime();
      if (expires instanceof Date) return expires;
      if (expires === Infinity) throw new Failure('never', MESSAGES.never);
    } catch (error) {
      if (error instanceof Failure) throw error;
    }
  }
  return undefined;
}

/** A base64url part decoded and parsed as JSON. */
function base64Json(part: string): Record<string, unknown> | undefined {
  const bytes = base64ToBytes(part);
  const text = bytes && utf8(bytes);
  return text === undefined ? undefined : parseJsonObject(text);
}

/** The number of parts in a signed JWT (JWS compact form). */
const JWT_PARTS = 3;

/**
 * `exp` from a value that is a signed JWT: exactly three base64url parts, the first a JSON header
 * naming its `alg`. Nothing is verified. A JWT without `exp` has nothing to read, which isn't the
 * same as never expiring. A fractional `exp` is dropped to the second.
 */
export function jwtExpiry(value: string | undefined): Date | undefined {
  const parts = value?.trim().split('.');
  if (parts?.length !== JWT_PARTS) return undefined;
  const [header, payload] = parts.map(base64Json);
  if (stringProp(header, 'alg') === undefined || !isRecord(payload)) return undefined;
  const exp = payload.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return undefined;
  return new Date(Math.floor(exp) * MS_PER_SECOND);
}
