import { createDecipheriv, createECDH, createHmac } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

/**
 * A software stand-in for the Secure Enclave, for tests and the fake helper: the
 * P-256 private key sits in the key file in the clear. Opens a `p256tag` stanza
 * with HPKE (RFC 9180: DHKEM(P-256, HKDF-SHA256), HKDF-SHA256, ChaCha20Poly1305,
 * base mode, info "age-encryption.org/p256tag"), as the `Keys` helper does with
 * CryptoKit. Only Node's own crypto, so `fake-helper.ts` runs without a build.
 */

const CURVE = 'prime256v1';
const INFO = Buffer.from('age-encryption.org/p256tag');
const KEM_P256 = 0x0010;
const KDF_SHA256 = 0x0001;
const AEAD_CHACHA = 0x0003;
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

function i2osp(value: number, length: number): Buffer {
  const out = Buffer.alloc(length);
  out.writeUIntBE(value, 0, length);
  return out;
}

const KEM_SUITE = Buffer.concat([Buffer.from('KEM'), i2osp(KEM_P256, 2)]);
const HPKE_SUITE = Buffer.concat([
  Buffer.from('HPKE'),
  i2osp(KEM_P256, 2),
  i2osp(KDF_SHA256, 2),
  i2osp(AEAD_CHACHA, 2),
]);

function labeledExtract(suite: Buffer, salt: Buffer, label: string, ikm: Buffer): Buffer {
  return createHmac('sha256', salt)
    .update(Buffer.concat([Buffer.from('HPKE-v1'), suite, Buffer.from(label), ikm]))
    .digest();
}

/** One HKDF-Expand block: every length here is at most 32 bytes. */
function labeledExpand(suite: Buffer, prk: Buffer, label: string, info: Buffer, length: number) {
  const labeled = Buffer.concat([
    i2osp(length, 2),
    Buffer.from('HPKE-v1'),
    suite,
    Buffer.from(label),
    info,
  ]);
  return createHmac('sha256', prk)
    .update(Buffer.concat([labeled, Buffer.from([1])]))
    .digest()
    .subarray(0, length);
}

function load(raw: Uint8Array) {
  const ecdh = createECDH(CURVE);
  ecdh.setPrivateKey(Buffer.from(raw));
  return ecdh;
}

export async function softwareCreate(keyFile: string): Promise<Uint8Array> {
  const ecdh = createECDH(CURVE);
  ecdh.generateKeys();
  await writeFile(keyFile, ecdh.getPrivateKey(), { mode: 0o600, flag: 'wx' });
  return new Uint8Array(ecdh.getPublicKey(null, 'compressed'));
}

export async function softwarePublicKey(keyFile: string): Promise<Uint8Array> {
  return new Uint8Array(load(await readFile(keyFile)).getPublicKey(null, 'compressed'));
}

export async function softwareOpen(
  keyFile: string,
  encapsulatedKey: Uint8Array,
  body: Uint8Array,
): Promise<Uint8Array> {
  const ecdh = load(await readFile(keyFile));
  const enc = Buffer.from(encapsulatedKey);
  const dh = ecdh.computeSecret(enc);
  const kemContext = Buffer.concat([enc, ecdh.getPublicKey()]);
  const empty = Buffer.alloc(0);
  const eaePrk = labeledExtract(KEM_SUITE, empty, 'eae_prk', dh);
  const shared = labeledExpand(KEM_SUITE, eaePrk, 'shared_secret', kemContext, KEY_BYTES);
  const pskIdHash = labeledExtract(HPKE_SUITE, empty, 'psk_id_hash', empty);
  const infoHash = labeledExtract(HPKE_SUITE, empty, 'info_hash', INFO);
  const context = Buffer.concat([Buffer.from([0]), pskIdHash, infoHash]);
  const secret = labeledExtract(HPKE_SUITE, shared, 'secret', empty);
  const key = labeledExpand(HPKE_SUITE, secret, 'key', context, KEY_BYTES);
  const nonce = labeledExpand(HPKE_SUITE, secret, 'base_nonce', context, NONCE_BYTES);
  const sealed = Buffer.from(body);
  const decipher = createDecipheriv('chacha20-poly1305', key, nonce, { authTagLength: TAG_BYTES });
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  return new Uint8Array(
    Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)),
      decipher.final(),
    ]),
  );
}

/** Counts prompts, and can refuse them like a cancelled Touch ID. */
export class SoftwareEnclave {
  prompts = 0;
  cancel = false;

  create(keyFile: string) {
    return softwareCreate(keyFile);
  }

  publicKey(keyFile: string) {
    return softwarePublicKey(keyFile);
  }

  async open(keyFile: string, encapsulatedKey: Uint8Array, body: Uint8Array) {
    this.prompts++;
    if (this.cancel) {
      const { UnlockCancelledError } = await import('../enclave');
      throw new UnlockCancelledError();
    }
    return softwareOpen(keyFile, encapsulatedKey, body);
  }
}
