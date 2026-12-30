import { base64nopad } from '@scure/base';
import {
  Decrypter,
  Encrypter,
  generateX25519Identity,
  identityToRecipient,
  type Stanza,
} from 'age-encryption';

/**
 * The age operations the vault uses, with no WebAuthn in them, so they can run in
 * the crypto Web Worker (`crypto.worker.ts`) or inline in tests. Plaintext and the
 * identity pass through here in memory only.
 */

/**
 * typage's default and what the `age` CLI writes. The CLI refuses files above 22
 * and typage refuses to decrypt above 20, so don't raise it.
 */
export const RECOVERY_SCRYPT_LOG_N = 18;

/** The file itself is at fault: not an age file, cut short, changed, or for another key. */
export class DamagedFileError extends Error {
  override name = 'DamagedFileError';
  constructor(options?: ErrorOptions) {
    super('This file is damaged, or it was encrypted to another key.', options);
  }
}

/**
 * Everything typage and its ciphers say about bad bytes. They throw plain `Error`s with
 * only a message, so this list is the one place that reads them; the versions are pinned,
 * and `age-ops.test.ts` breaks a file at every byte to keep it complete. Anything not
 * listed (out of memory, an internal fault) says nothing about the file.
 */
const BAD_FILE_MESSAGES: ReadonlySet<string> = new Set([
  // The header.
  'invalid non-ASCII byte in header',
  'invalid header',
  'invalid stanza',
  'invalid X25519 stanza',
  'Excess padding',
  "no identity matched any of the file's recipients",
  'invalid header HMAC',
  'invalid private or public key received',
  // The payload.
  'stream ended before reading 16 bytes',
  'invalid tag',
  '"ciphertext" expected length >= tagLength=16',
  'final chunk is empty',
]);
/** The same, for the messages that quote what they found. */
const BAD_FILE_PREFIXES = ['invalid version ', 'Unknown letter "', 'Non-zero padding: '];

function saysBadFile(error: unknown): boolean {
  if (!(error instanceof Error) || error.name !== 'Error') return false;
  const { message } = error;
  return (
    BAD_FILE_MESSAGES.has(message) || BAD_FILE_PREFIXES.some((prefix) => message.startsWith(prefix))
  );
}

const X25519 = 'X25519';
const X25519_BITS = 256;

/**
 * Whether a key share is one X25519 refuses for every key. WebCrypto reports that as a bare
 * `OperationError`, so a new key pair that works on itself but not on the share tells it
 * from a failure of the crypto. Without this, one crafted copy would never count as damaged.
 */
async function isRefusedShare(share: Uint8Array): Promise<boolean> {
  const { subtle } = globalThis.crypto;
  const pair = await subtle.generateKey({ name: X25519 }, false, ['deriveBits']);
  if (!('privateKey' in pair)) return false;
  const derive = (point: CryptoKey) =>
    subtle.deriveBits({ name: X25519, public: point }, pair.privateKey, X25519_BITS);
  await derive(pair.publicKey);
  const point = await subtle.importKey('raw', new Uint8Array(share), { name: X25519 }, false, []);
  return derive(point).then(() => false, isOperationError);
}

function isOperationError(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'OperationError';
}

async function hasRefusedShare(stanzas: Stanza[]): Promise<boolean> {
  try {
    for (const { args } of stanzas) {
      const [type, share] = args;
      if (type !== X25519 || share === undefined) continue;
      // oxlint-disable-next-line no-await-in-loop -- stops at the first
      if (await isRefusedShare(base64nopad.decode(share))) return true;
    }
  } catch {
    // The crypto itself fails, so nothing is known about the file.
  }
  return false;
}

/** The bytes as a stream. */
function toStream(data: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
}

/**
 * Collects a stream. typage does it with `new Response(stream).arrayBuffer()`, and there
 * browsers replace the stream's own error with "Failed to fetch".
 */
async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read in order
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  return all;
}

export const ageOps = {
  /** A fresh vault key: an ordinary age X25519 identity and its recipient. */
  async generateIdentity(): Promise<{ identity: string; recipient: string }> {
    const identity = await generateX25519Identity();
    return { identity, recipient: await identityToRecipient(identity) };
  },

  recipientOf(identity: string): Promise<string> {
    return identityToRecipient(identity);
  },

  encrypt(recipient: string, data: Uint8Array): Promise<Uint8Array> {
    const e = new Encrypter();
    e.addRecipient(recipient);
    return e.encrypt(data);
  },

  /** Throws `DamagedFileError` only when the bytes are at fault; any other failure as it came. */
  async decrypt(identity: string, data: Uint8Array): Promise<Uint8Array> {
    const d = new Decrypter();
    let stanzas: Stanza[] = [];
    d.addIdentity({
      unwrapFileKey(found) {
        stanzas = found;
        return null;
      },
    });
    d.addIdentity(identity);
    try {
      return await readAll(await d.decrypt(toStream(data)));
    } catch (cause) {
      const isBad =
        saysBadFile(cause) || (isOperationError(cause) && (await hasRefusedShare(stanzas)));
      throw isBad ? new DamagedFileError({ cause }) : cause;
    }
  },

  /** Encrypts `secret` with a passphrase (scrypt). Slow on purpose at the real factor. */
  wrapWithPassphrase(passphrase: string, secret: string, logN: number): Promise<Uint8Array> {
    const e = new Encrypter();
    e.setPassphrase(passphrase);
    e.setScryptWorkFactor(logN);
    return e.encrypt(secret);
  },

  /** The work factor comes from the file, so this is as slow as the wrap was. */
  unwrapWithPassphrase(passphrase: string, data: Uint8Array): Promise<string> {
    const d = new Decrypter();
    d.addPassphrase(passphrase);
    return d.decrypt(data, 'text');
  },
};

export type AgeOps = typeof ageOps;
