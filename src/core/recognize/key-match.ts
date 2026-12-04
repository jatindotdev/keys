/**
 * Tells whether a PEM private key belongs to a certificate, by comparing public keys with
 * WebCrypto: the key is imported and exported as a JWK (which carries its public part), and so is
 * each certificate's public key. Reads PKCS8 (`PRIVATE KEY`), PKCS1 (`RSA PRIVATE KEY`) and SEC1
 * (`EC PRIVATE KEY`) keys for RSA, P-256, P-384, P-521 and Ed25519. Encrypted keys can't be read.
 */
import * as asn1js from 'asn1js';
import * as pkijs from 'pkijs';

import { pemBlocks, toArrayBuffer } from '../expiry/bytes';

const OID_RSA = '1.2.840.113549.1.1.1';
const OID_EC = '1.2.840.10045.2.1';
const OID_ED25519 = '1.3.101.112';
const CURVES: Readonly<Record<string, string>> = {
  '1.2.840.10045.3.1.7': 'P-256',
  '1.3.132.0.34': 'P-384',
  '1.3.132.0.35': 'P-521',
};
const PKCS8_VERSION = 0;

type ImportParams = RsaHashedImportParams | EcKeyImportParams | Algorithm;

/** WebCrypto import parameters for a key's algorithm, or undefined when unsupported. */
function importParams(algorithm: pkijs.AlgorithmIdentifier): ImportParams | undefined {
  switch (algorithm.algorithmId) {
    case OID_RSA:
      return { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
    case OID_EC: {
      const params: unknown = algorithm.algorithmParams;
      const curve =
        params instanceof asn1js.ObjectIdentifier
          ? CURVES[params.valueBlock.toString()]
          : undefined;
      return curve ? { name: 'ECDSA', namedCurve: curve } : undefined;
    }
    case OID_ED25519:
      return { name: 'Ed25519' };
    default:
      return undefined;
  }
}

/** The public members of a JWK as one string, so two keys compare with `===`. */
function publicId(jwk: JsonWebKey): string | undefined {
  if (jwk.kty === 'RSA' && jwk.n && jwk.e) return `RSA:${jwk.n}:${jwk.e}`;
  if (jwk.kty === 'EC' && jwk.x && jwk.y) return `EC:${jwk.crv}:${jwk.x}:${jwk.y}`;
  if (jwk.kty === 'OKP' && jwk.x) return `OKP:${jwk.crv}:${jwk.x}`;
  return undefined;
}

function wrapPkcs8(algorithm: pkijs.AlgorithmIdentifier, inner: Uint8Array): ArrayBuffer {
  return new pkijs.PrivateKeyInfo({
    version: PKCS8_VERSION,
    privateKeyAlgorithm: algorithm,
    privateKey: new asn1js.OctetString({ valueHex: toArrayBuffer(inner) }),
  })
    .toSchema()
    .toBER(false);
}

/** The key as PKCS8 bytes, wrapping PKCS1 and SEC1 keys. Undefined when unreadable. */
function pkcs8Of(text: string): ArrayBuffer | undefined {
  if (text.includes('ENCRYPTED')) return undefined;
  const label = /-----BEGIN ((?:RSA |EC )?PRIVATE KEY)-----/.exec(text)?.[1];
  const der = label ? pemBlocks(text, label)[0] : undefined;
  if (!label || !der) return undefined;
  if (label === 'PRIVATE KEY') return toArrayBuffer(der);
  if (label === 'RSA PRIVATE KEY') {
    const rsa = new pkijs.AlgorithmIdentifier({
      algorithmId: OID_RSA,
      algorithmParams: new asn1js.Null(),
    });
    return wrapPkcs8(rsa, der);
  }
  const curve = pkijs.ECPrivateKey.fromBER(toArrayBuffer(der)).namedCurve;
  if (!curve) return undefined;
  const ec = new pkijs.AlgorithmIdentifier({
    algorithmId: OID_EC,
    algorithmParams: new asn1js.ObjectIdentifier({ value: curve }),
  });
  return wrapPkcs8(ec, der);
}

/**
 * The public key of the first PEM private key in `text`, as a comparable id. Undefined when it
 * can't be read: encrypted, an unsupported algorithm, or not a key.
 */
export async function privateKeyPublicId(text: string): Promise<string | undefined> {
  try {
    const pkcs8 = pkcs8Of(text);
    if (!pkcs8) return undefined;
    const params = importParams(pkijs.PrivateKeyInfo.fromBER(pkcs8).privateKeyAlgorithm);
    if (!params) return undefined;
    const key = await crypto.subtle.importKey('pkcs8', pkcs8, params, true, ['sign']);
    return publicId(await crypto.subtle.exportKey('jwk', key));
  } catch {
    return undefined;
  }
}

/** The public key ids of every PEM certificate in `text` that can be read. */
export async function certificatePublicIds(text: string): Promise<string[]> {
  const ids = await Promise.all(
    pemBlocks(text, 'CERTIFICATE').map(async (der) => {
      try {
        const spki = pkijs.Certificate.fromBER(toArrayBuffer(der)).subjectPublicKeyInfo;
        const params = importParams(spki.algorithm);
        if (!params) return undefined;
        const spkiDer = spki.toSchema().toBER(false);
        const key = await crypto.subtle.importKey('spki', spkiDer, params, true, ['verify']);
        return publicId(await crypto.subtle.exportKey('jwk', key));
      } catch {
        return undefined;
      }
    }),
  );
  return ids.filter((id) => id !== undefined);
}
