/**
 * Test fixtures built at test time, so no credential (real or fake) is ever committed as a file:
 * self-signed certificates, JKS and PKCS12 keystores, SSH certificates and JWTs. For tests only.
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

import { toArrayBuffer } from './bytes';
import { JKS_MAGIC, jksDigest } from './keystore';

const EC_KEY = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const RSA_KEY = {
  name: 'RSASSA-PKCS1-v1_5',
  modulusLength: 2048,
  publicExponent: new Uint8Array([1, 0, 1]),
  hash: 'SHA-256',
} as const;
const OID_P256 = '1.2.840.10045.3.1.7';
const OID_COMMON_NAME = '2.5.4.3';
const OID_SUBJECT_ALT_NAME = '2.5.29.17';
const GENERAL_NAME_DNS = 2;
const X509_V3 = 2;
const DAY_MS = 86_400_000;
const MS_PER_SECOND = 1000;

export interface TestCertificate {
  der: Uint8Array;
  pem: string;
  keys: CryptoKeyPair;
  notAfter: Date;
}

/** A self-signed P-256 (or RSA) certificate for `cn`, valid until `notAfter` (to the second). */
export async function makeCertificate(
  cn: string,
  notAfter: Date,
  dnsNames: string[] = [cn],
  algorithm: 'P-256' | 'RSA' = 'P-256',
): Promise<TestCertificate> {
  const keys = await crypto.subtle.generateKey(algorithm === 'RSA' ? RSA_KEY : EC_KEY, true, [
    'sign',
    'verify',
  ]);
  const cert = new pkijs.Certificate();
  cert.version = X509_V3;
  cert.serialNumber = new asn1js.Integer({ value: 1 });
  const name = () =>
    new pkijs.AttributeTypeAndValue({
      type: OID_COMMON_NAME,
      value: new asn1js.Utf8String({ value: cn }),
    });
  cert.issuer.typesAndValues.push(name());
  cert.subject.typesAndValues.push(name());
  const after = new Date(Math.floor(notAfter.getTime() / MS_PER_SECOND) * MS_PER_SECOND);
  cert.notBefore.value = new Date(after.getTime() - DAY_MS);
  cert.notAfter.value = after;
  if (dnsNames.length) {
    const san = new pkijs.GeneralNames({
      names: dnsNames.map((value) => new pkijs.GeneralName({ type: GENERAL_NAME_DNS, value })),
    });
    cert.extensions = [
      new pkijs.Extension({
        extnID: OID_SUBJECT_ALT_NAME,
        critical: false,
        extnValue: san.toSchema().toBER(false),
      }),
    ];
  }
  await cert.subjectPublicKeyInfo.importKey(keys.publicKey);
  await cert.sign(keys.privateKey, 'SHA-256');
  const der = new Uint8Array(cert.toSchema(true).toBER(false));
  return { der, pem: pem('CERTIFICATE', der), keys, notAfter: after };
}

function pem(label: string, der: Uint8Array): string {
  const lines = btoa(String.fromCharCode(...der)).match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

/** A PKCS8 PEM private key, as `.p8` and `.key` files hold. */
export async function privateKeyPem(keys: CryptoKeyPair): Promise<string> {
  return pem(
    'PRIVATE KEY',
    new Uint8Array(await crypto.subtle.exportKey('pkcs8', keys.privateKey)),
  );
}

async function pkcs8Info(keys: CryptoKeyPair): Promise<pkijs.PrivateKeyInfo> {
  return pkijs.PrivateKeyInfo.fromBER(await crypto.subtle.exportKey('pkcs8', keys.privateKey));
}

/** A PKCS1 `RSA PRIVATE KEY` PEM, as older OpenSSL writes. */
export async function rsaPrivateKeyPem(keys: CryptoKeyPair): Promise<string> {
  const info = await pkcs8Info(keys);
  return pem('RSA PRIVATE KEY', new Uint8Array(info.privateKey.valueBlock.valueHexView));
}

/** A SEC1 `EC PRIVATE KEY` PEM for a P-256 key, with its curve named, as OpenSSL writes. */
export async function ecPrivateKeyPem(keys: CryptoKeyPair): Promise<string> {
  const ec = (await pkcs8Info(keys)).parsedKey;
  if (!(ec instanceof pkijs.ECPrivateKey)) throw new Error('not an EC key');
  ec.namedCurve = OID_P256;
  return pem('EC PRIVATE KEY', new Uint8Array(ec.toSchema().toBER(false)));
}

function u16(n: number): number[] {
  return [n >> 8, n & 0xff];
}

function u32(n: number): number[] {
  return [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}

/** A version 2 JKS keystore of trusted-certificate entries, sealed with `password`. */
export async function makeJks(
  entries: { alias: string; der: Uint8Array }[],
  password: string,
): Promise<Uint8Array> {
  const body: number[] = [...JKS_MAGIC, ...u32(2), ...u32(entries.length)];
  const enc = new TextEncoder();
  for (const e of entries) {
    const alias = enc.encode(e.alias);
    const type = enc.encode('X.509');
    body.push(...u32(2), ...u16(alias.length), ...alias, ...Array.from({ length: 8 }, () => 0));
    body.push(...u16(type.length), ...type, ...u32(e.der.length), ...e.der);
  }
  const bytes = new Uint8Array(body);
  const digest = await jksDigest(bytes, password);
  const out = new Uint8Array(bytes.length + digest.length);
  out.set(bytes);
  out.set(digest, bytes.length);
  return out;
}

const OID_CERT_BAG = '1.2.840.113549.1.12.10.1.3';
const OID_KEY_BAG = '1.2.840.113549.1.12.10.1.1';
const OID_X509_CERT = '1.2.840.113549.1.9.22.1';
const OID_FRIENDLY_NAME = '1.2.840.113549.1.9.20';
const OID_LOCAL_KEY_ID = '1.2.840.113549.1.9.21';
const PKCS12_ITERATIONS = 1000;
const AES_KEY_BITS = 128;

function bagAttributes(alias: string): pkijs.Attribute[] {
  return [
    new pkijs.Attribute({
      type: OID_FRIENDLY_NAME,
      values: [new asn1js.BmpString({ value: alias })],
    }),
    new pkijs.Attribute({
      type: OID_LOCAL_KEY_ID,
      values: [new asn1js.OctetString({ valueHex: new Uint8Array([1, 2, 3, 4]).buffer })],
    }),
  ];
}

/** A PKCS12 file holding the certificate and its key, encrypted with AES (PBES2) and HMAC-SHA-256. */
export async function makePkcs12(
  cert: TestCertificate,
  password: string,
  alias = 'key',
): Promise<Uint8Array> {
  const pw = toArrayBuffer(new TextEncoder().encode(password));
  const pkiCert = pkijs.Certificate.fromBER(toArrayBuffer(cert.der));
  const keyInfo = pkijs.PrivateKeyInfo.fromBER(
    await crypto.subtle.exportKey('pkcs8', cert.keys.privateKey),
  );
  const contents = new pkijs.SafeContents({
    safeBags: [
      new pkijs.SafeBag({
        bagId: OID_CERT_BAG,
        bagValue: new pkijs.CertBag({ certId: OID_X509_CERT, parsedValue: pkiCert }),
        bagAttributes: bagAttributes(alias),
      }),
      new pkijs.SafeBag({
        bagId: OID_KEY_BAG,
        bagValue: keyInfo,
        bagAttributes: bagAttributes(alias),
      }),
    ],
  });
  const safe = new pkijs.AuthenticatedSafe({
    parsedValue: { safeContents: [{ privacyMode: 1, value: contents }] },
  });
  await safe.makeInternalValues({
    safeContents: [
      {
        password: pw,
        contentEncryptionAlgorithm: { name: 'AES-CBC', length: AES_KEY_BITS },
        hmacHashAlgorithm: 'SHA-256',
        iterationCount: PKCS12_ITERATIONS,
      },
    ],
  });
  const pfx = new pkijs.PFX({ parsedValue: { integrityMode: 0, authenticatedSafe: safe } });
  await pfx.makeInternalValues({
    password: pw,
    iterations: PKCS12_ITERATIONS,
    pbkdf2HashAlgorithm: 'SHA-256',
    hmacHashAlgorithm: 'SHA-256',
  });
  return new Uint8Array(pfx.toSchema().toBER(false));
}

function sshString(bytes: Uint8Array | number[]): number[] {
  return [...u32(bytes.length), ...bytes];
}

function u64(n: bigint): number[] {
  const out = new Uint8Array(8);
  new DataView(out.buffer).setBigUint64(0, n);
  return [...out];
}

/**
 * An ed25519 OpenSSH certificate line (`ssh-ed25519-cert-v01@openssh.com <base64>`) valid until
 * `validBefore` (or forever). Only the fields up to `valid before` are meaningful; nothing signs it.
 */
export function makeSshCertificateLine(validBefore: Date | 'forever'): string {
  const enc = new TextEncoder();
  const type = 'ssh-ed25519-cert-v01@openssh.com';
  const before =
    validBefore === 'forever'
      ? 0xffff_ffff_ffff_ffffn
      : BigInt(Math.floor(validBefore.getTime() / MS_PER_SECOND));
  const blob = [
    ...sshString(enc.encode(type)),
    ...sshString(Array.from({ length: 32 }, () => 7)),
    ...sshString(Array.from({ length: 32 }, () => 9)),
    ...u64(1n),
    ...u32(1),
    ...sshString(enc.encode('test')),
    ...sshString([]),
    ...u64(0n),
    ...u64(before),
    ...sshString([]),
    ...sshString([]),
  ];
  return `${type} ${btoa(String.fromCharCode(...blob))} test@example\n`;
}

function base64url(text: string): string {
  return btoa(text).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

/** An unsigned-looking JWT with the given payload (the signature is junk; nothing verifies it). */
export function makeJwt(
  payload: Record<string, unknown>,
  header: Record<string, unknown> = { alg: 'HS256', typ: 'JWT' },
): string {
  return `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}.c2lnbmF0dXJl`;
}
