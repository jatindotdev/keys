/**
 * Opens keystores: JKS and JCEKS by hand (a simple format, and certificates in it aren't
 * encrypted) and PKCS12 with pkijs. Used to check passwords at import and to read certificate
 * dates. Nothing read here is kept or logged.
 *
 * PKCS12 support is what pkijs and WebCrypto give: PBES2 (AES) encryption and HMAC integrity,
 * which OpenSSL 3 and Java 18+ write by default. Bundles encrypted with the legacy PKCS12 ciphers
 * (3DES, RC2-40; older OpenSSL and some Keychain exports) still have their password checked, but
 * their certificates can't be read, so no date comes out of them.
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

import { isRecord, Reader, startsWith, toArrayBuffer } from './bytes';

export const JKS_MAGIC = [0xfe, 0xed, 0xfe, 0xed] as const;
export const JCEKS_MAGIC = [0xce, 0xce, 0xce, 0xce] as const;
/** A DER SEQUENCE: how every PKCS12 file starts. */
export const DER_SEQUENCE = 0x30;

/** The SHA-1 digest that ends a JKS file. */
const JKS_DIGEST_BYTES = 20;
/** The smallest JKS: magic, version, count and digest. */
const JKS_MIN_BYTES = 32;
/** Mixed into the JKS integrity digest after the password, by the format's definition. */
const JKS_WHITENER = 'Mighty Aphrodite';
const JKS_PRIVATE_KEY_ENTRY = 1;
const JKS_TRUSTED_CERT_ENTRY = 2;
/** Version 2 stores each certificate's type ("X.509") before it. */
const JKS_VERSION_WITH_CERT_TYPE = 2;
const JKS_TIMESTAMP_BYTES = 8;

const OID_CERT_BAG = '1.2.840.113549.1.12.10.1.3';
const OID_SHROUDED_KEY_BAG = '1.2.840.113549.1.12.10.1.2';
const OID_KEY_BAG = '1.2.840.113549.1.12.10.1.1';
const OID_FRIENDLY_NAME = '1.2.840.113549.1.9.20';
const OID_LOCAL_KEY_ID = '1.2.840.113549.1.9.21';

export type KeystoreFormat = 'JKS' | 'JCEKS' | 'PKCS12';

/** The keystore format from its first bytes, or undefined when it isn't one. */
export function keystoreFormat(bytes: Uint8Array): KeystoreFormat | undefined {
  if (startsWith(bytes, JKS_MAGIC)) return 'JKS';
  if (startsWith(bytes, JCEKS_MAGIC)) return 'JCEKS';
  if (bytes[0] === DER_SEQUENCE) return 'PKCS12';
  return undefined;
}

export type KeystoreCheck =
  /** The store password opens it. `aliases` are the entries inside, sorted. */
  | { result: 'opens'; aliases: string[] }
  | { result: 'wrong-password' }
  /** The store password is right but the key password isn't (PKCS12 keystores). */
  | { result: 'wrong-key-password' }
  /** Keys can't read this format, so it can't say whether the password is right. */
  | { result: 'cant-check'; reason: string };

/**
 * Checks a keystore's store password, and for PKCS12 keystores the key password too when given
 * (JKS key passwords protect the key with a proprietary cipher Keys doesn't implement).
 */
export async function checkKeystore(
  bytes: Uint8Array,
  storePassword: string,
  keyPassword?: string,
): Promise<KeystoreCheck> {
  const format = keystoreFormat(bytes);
  if (format === 'JKS' || format === 'JCEKS') return checkJks(bytes, storePassword);
  if (format === 'PKCS12') {
    const opened = await openPkcs12(bytes, storePassword);
    if (opened.result !== 'opened') {
      return opened.result === 'wrong-password'
        ? opened
        : { result: 'cant-check', reason: opened.reason };
    }
    if (
      keyPassword !== undefined &&
      keyPassword !== storePassword &&
      !(await opensKeys(opened.keys, keyPassword))
    ) {
      return { result: 'wrong-key-password' };
    }
    const aliases = new Set<string>();
    for (const entry of [...opened.keys, ...opened.certificates])
      if (entry.friendlyName) aliases.add(entry.friendlyName);
    return { result: 'opens', aliases: [...aliases].toSorted() };
  }
  return { result: 'cant-check', reason: 'not a keystore format Keys knows' };
}

/** The password as UTF-16BE, as the JKS digest hashes it. */
function utf16be(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);
    out[i * 2] = unit >> 8;
    out[i * 2 + 1] = unit & 0xff;
  }
  return out;
}

/** SHA-1(password as UTF-16BE ‖ "Mighty Aphrodite" ‖ body): what JKS and JCEKS end with. */
export async function jksDigest(body: Uint8Array, password: string): Promise<Uint8Array> {
  const whitener = new TextEncoder().encode(JKS_WHITENER);
  const pw = utf16be(password);
  const input = new Uint8Array(pw.length + whitener.length + body.length);
  input.set(pw);
  input.set(whitener, pw.length);
  input.set(body, pw.length + whitener.length);
  return new Uint8Array(await crypto.subtle.digest('SHA-1', input));
}

async function checkJks(bytes: Uint8Array, password: string): Promise<KeystoreCheck> {
  if (bytes.length < JKS_MIN_BYTES)
    return { result: 'cant-check', reason: 'keystore is too short' };
  const body = bytes.subarray(0, bytes.length - JKS_DIGEST_BYTES);
  const digest = bytes.subarray(bytes.length - JKS_DIGEST_BYTES);
  const expected = await jksDigest(body, password);
  if (!expected.every((b, i) => b === digest[i])) return { result: 'wrong-password' };
  const entries = jksEntries(body);
  if (!entries)
    return { result: 'cant-check', reason: "password is right, but the entries couldn't be read" };
  return { result: 'opens', aliases: entries.map((e) => e.alias).toSorted() };
}

export interface JksEntry {
  alias: string;
  /** DER certificates: a key entry's chain, or one trusted certificate. */
  certificates: Uint8Array[];
}

/**
 * Each entry's alias and certificates. JKS keeps certificates unencrypted, so no password is
 * needed. Undefined when the file isn't a JKS or JCEKS keystore this walker can read.
 */
export function jksCertificates(bytes: Uint8Array): JksEntry[] | undefined {
  const format = keystoreFormat(bytes);
  if ((format !== 'JKS' && format !== 'JCEKS') || bytes.length < JKS_MIN_BYTES) return undefined;
  return jksEntries(bytes.subarray(0, bytes.length - JKS_DIGEST_BYTES));
}

/** Walks a JKS body: private-key entries and trusted certificates. JCEKS secret keys end the walk. */
function jksEntries(body: Uint8Array): JksEntry[] | undefined {
  const r = new Reader(body);
  if (!r.take(JKS_MAGIC.length)) return undefined;
  const version = r.u32();
  const count = r.u32();
  if (version === undefined || count === undefined) return undefined;
  const entries: JksEntry[] = [];
  for (let n = 0; n < count; n++) {
    const tag = r.u32();
    const aliasLength = r.u16();
    if (tag === undefined || aliasLength === undefined) return undefined;
    const alias = r.take(aliasLength);
    if (!alias || !r.take(JKS_TIMESTAMP_BYTES)) return undefined;
    let certCount: number | undefined;
    if (tag === JKS_PRIVATE_KEY_ENTRY) {
      const keyLength = r.u32();
      if (keyLength === undefined || !r.take(keyLength)) return undefined;
      certCount = r.u32();
    } else if (tag === JKS_TRUSTED_CERT_ENTRY) {
      certCount = 1;
    } else {
      return undefined;
    }
    if (certCount === undefined) return undefined;
    const certificates: Uint8Array[] = [];
    for (let c = 0; c < certCount; c++) {
      if (version === JKS_VERSION_WITH_CERT_TYPE) {
        const typeLength = r.u16();
        if (typeLength === undefined || !r.take(typeLength)) return undefined;
      }
      const certLength = r.u32();
      const cert = certLength === undefined ? undefined : r.take(certLength);
      if (!cert) return undefined;
      certificates.push(cert.slice());
    }
    entries.push({ alias: new TextDecoder().decode(alias), certificates });
  }
  return entries;
}

export interface Pkcs12Certificate {
  certificate: pkijs.Certificate;
  notAfter: Date;
  friendlyName?: string;
  localKeyId?: string;
}

export interface Pkcs12Key {
  friendlyName?: string;
  localKeyId?: string;
  /** Present for an encrypted key, to check a separate key password against. */
  shrouded?: pkijs.PKCS8ShroudedKeyBag;
}

export type Pkcs12Opened =
  | { result: 'opened'; certificates: Pkcs12Certificate[]; keys: Pkcs12Key[]; unreadable: boolean }
  | { result: 'wrong-password' }
  | { result: 'unreadable'; reason: string };

function attribute(bag: pkijs.SafeBag, oid: string): asn1js.AsnType | undefined {
  const values = bag.bagAttributes?.find((a) => a.type === oid)?.values as
    | asn1js.AsnType[]
    | undefined;
  return values?.[0];
}

function friendlyName(bag: pkijs.SafeBag): string | undefined {
  const value = attribute(bag, OID_FRIENDLY_NAME);
  return value instanceof asn1js.BmpString ? value.valueBlock.value : undefined;
}

function localKeyId(bag: pkijs.SafeBag): string | undefined {
  const value = attribute(bag, OID_LOCAL_KEY_ID);
  if (!(value instanceof asn1js.OctetString)) return undefined;
  return Array.from(value.valueBlock.valueHexView, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Opens a PKCS12 file with its password: checks the MAC (a wrong password fails here), then
 * reads the certificates and notes the keys. `unreadable` is set when some contents use a cipher
 * Keys can't decrypt, so their certificates are missing.
 */
export async function openPkcs12(bytes: Uint8Array, password: string): Promise<Pkcs12Opened> {
  const pw = toArrayBuffer(new TextEncoder().encode(password));
  let pfx: pkijs.PFX;
  try {
    pfx = pkijs.PFX.fromBER(toArrayBuffer(bytes));
  } catch {
    return { result: 'unreadable', reason: 'not a PKCS12 file' };
  }
  try {
    await pfx.parseInternalValues({ password: pw, checkIntegrity: true });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message.includes('Integrity')) return { result: 'wrong-password' };
    return { result: 'unreadable', reason: "the bundle's integrity check couldn't be run" };
  }
  const safe: unknown = pfx.parsedValue?.authenticatedSafe;
  if (!(safe instanceof pkijs.AuthenticatedSafe))
    return { result: 'unreadable', reason: 'the bundle has no contents' };
  const certificates: Pkcs12Certificate[] = [];
  const keys: Pkcs12Key[] = [];
  let unreadable = false;
  const contents: pkijs.SafeContents[] = [];
  for (const info of safe.safeContents) {
    try {
      const one = new pkijs.AuthenticatedSafe({ safeContents: [info] });
      await one.parseInternalValues({ safeContents: [{ password: pw }] });
      // pkijs types `parsedValue.safeContents` as `any[]`, so narrow it before use.
      const parsedValue: unknown = one.parsedValue;
      const list = isRecord(parsedValue) ? parsedValue.safeContents : undefined;
      const first: unknown = Array.isArray(list) ? (list as unknown[])[0] : undefined;
      const parsed: unknown = isRecord(first) ? first.value : undefined;
      if (parsed instanceof pkijs.SafeContents) contents.push(parsed);
    } catch {
      unreadable = true;
    }
  }
  for (const content of contents) {
    for (const bag of content.safeBags) {
      const meta: { friendlyName?: string; localKeyId?: string } = {};
      const name = friendlyName(bag);
      const id = localKeyId(bag);
      if (name !== undefined) meta.friendlyName = name;
      if (id !== undefined) meta.localKeyId = id;
      if (bag.bagId === OID_CERT_BAG && bag.bagValue instanceof pkijs.CertBag) {
        const cert = bag.bagValue.parsedValue as unknown;
        if (cert instanceof pkijs.Certificate) {
          certificates.push({ certificate: cert, notAfter: cert.notAfter.value, ...meta });
        }
      } else if (
        bag.bagId === OID_SHROUDED_KEY_BAG &&
        bag.bagValue instanceof pkijs.PKCS8ShroudedKeyBag
      ) {
        keys.push({ ...meta, shrouded: bag.bagValue });
      } else if (bag.bagId === OID_KEY_BAG) {
        keys.push(meta);
      }
    }
  }
  return { result: 'opened', certificates, keys, unreadable };
}

interface ShroudedDecrypt {
  parseInternalValues(parameters: { password: ArrayBuffer }): Promise<void>;
}

/**
 * pkijs marks `PKCS8ShroudedKeyBag.parseInternalValues` protected in its types, though it's the
 * documented way to decrypt the bag; this guard reaches it without a cast.
 */
function canDecrypt(bag: unknown): bag is ShroudedDecrypt {
  return (
    typeof bag === 'object' &&
    bag !== null &&
    'parseInternalValues' in bag &&
    typeof bag.parseInternalValues === 'function'
  );
}

async function opensKeys(keys: Pkcs12Key[], password: string): Promise<boolean> {
  const pw = toArrayBuffer(new TextEncoder().encode(password));
  for (const key of keys) {
    if (!key.shrouded) continue;
    try {
      const bag: unknown = key.shrouded;
      if (canDecrypt(bag)) await bag.parseInternalValues({ password: pw });
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * The certificates whose dates count: each key entry's chain (the certificate sharing its
 * `localKeyId` or name, then its issuers), only `alias`'s when it's set and present, or every
 * certificate when the bundle has no key entry.
 */
export function pkcs12Chains(
  opened: Extract<Pkcs12Opened, { result: 'opened' }>,
  alias?: string,
): Pkcs12Certificate[] {
  const named = (e: { friendlyName?: string }) => alias !== undefined && e.friendlyName === alias;
  const hasAlias = alias !== undefined && [...opened.keys, ...opened.certificates].some(named);
  const keys = opened.keys.filter((k) => !hasAlias || named(k));
  if (!keys.length) {
    return hasAlias ? opened.certificates.filter(named) : opened.certificates;
  }
  const chain: Pkcs12Certificate[] = [];
  for (const key of keys) {
    let cert = opened.certificates.find(
      (c) =>
        (key.localKeyId !== undefined && c.localKeyId === key.localKeyId) ||
        (key.friendlyName !== undefined && c.friendlyName === key.friendlyName),
    );
    while (cert && !chain.includes(cert)) {
      chain.push(cert);
      const current: Pkcs12Certificate = cert;
      cert = opened.certificates.find(
        (c) => c !== current && c.certificate.subject.isEqual(current.certificate.issuer),
      );
    }
  }
  return chain;
}
