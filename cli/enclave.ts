import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';

import { bech32 } from '@scure/base';
import { Decrypter, Encrypter, type Identity, type Stanza } from 'age-encryption';

import { CLI_STANZA } from '@/vault/slots';

import { CliError, EXIT } from './errors';

/**
 * The CLI's unlock slot: the vault identity encrypted (standard age) to an
 * `age1tag1` recipient, the public half of a Secure Enclave P-256 key on this Mac.
 * typage writes that stanza natively (`p256tag`); opening one needs the private
 * key, which only the Enclave can use, so the `Keys` helper (Swift, `enclave/`) does
 * that one step: it turns the stanza into the 16-byte age file key. typage does
 * the rest (header MAC, payload), so no new crypto format exists. With the
 * bucket and the recovery key, `age` alone still opens everything.
 */

/** The Secure Enclave as the CLI needs it. `HelperEnclave` is the real one; tests use a software key. */
export interface Enclave {
  /** Makes a new key, stored only in `keyFile`. Returns its public key (SEC1 compressed, 33 bytes). No prompt. */
  create(keyFile: string): Promise<Uint8Array>;
  /** The public key of the key in `keyFile`. No prompt. */
  publicKey(keyFile: string): Promise<Uint8Array>;
  /** Opens one `p256tag` stanza with the key: prompts for Touch ID or the password. Returns the file key. */
  open(keyFile: string, encapsulatedKey: Uint8Array, body: Uint8Array): Promise<Uint8Array>;
}

/** The prompt was cancelled or failed. */
export class UnlockCancelledError extends CliError {
  override name = 'UnlockCancelledError';
  constructor() {
    super('Unlock was cancelled.', EXIT.locked);
  }
}

const HELPER_CANCELLED = 2;
const STANZA_LABEL = 'age-encryption.org/p256tag';
const COMPRESSED_KEY_BYTES = 33;
const TAG_BYTES = 4;

function run(helper: string, args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(helper, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => (out += chunk));
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (err += chunk));
    child.on('error', () =>
      reject(
        new CliError(
          `Can’t run ${helper}. Run keys update, or pnpm build:cli in the repo.`,
          EXIT.setup,
        ),
      ),
    );
    child.on('close', (code) => {
      if (code === 0) resolve(out.trim());
      else if (code === HELPER_CANCELLED) reject(new UnlockCancelledError());
      else reject(new CliError(err.trim() || 'The Secure Enclave helper failed.'));
    });
    child.stdin.end(input);
  });
}

function fromBase64(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'));
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/** The Swift helper (`enclave/keys-enclave.swift`), run once per operation. */
export class HelperEnclave implements Enclave {
  constructor(private readonly helper: string) {}

  async create(keyFile: string) {
    return fromBase64(await run(this.helper, ['create', keyFile]));
  }

  async publicKey(keyFile: string) {
    return fromBase64(await run(this.helper, ['public', keyFile]));
  }

  async open(keyFile: string, encapsulatedKey: Uint8Array, body: Uint8Array) {
    return fromBase64(
      await run(this.helper, ['open', keyFile], `${toBase64(encapsulatedKey)} ${toBase64(body)}\n`),
    );
  }
}

/** The `age1tag1...` recipient for a compressed P-256 public key. */
export function tagRecipient(publicKey: Uint8Array): string {
  if (publicKey.length !== COMPRESSED_KEY_BYTES)
    throw new Error('Expected a compressed P-256 key.');
  return bech32.encode('age1tag', bech32.toWords(publicKey), false);
}

/**
 * The stanza's 4-byte tag, which says which key it's for: HKDF-Extract(SHA-256,
 * salt = the label, ikm = encapsulated key || SHA-256(recipient)[:4]), as typage
 * writes it.
 */
export function stanzaTag(encapsulatedKey: Uint8Array, publicKey: Uint8Array): Uint8Array {
  const recipientHash = createHash('sha256').update(publicKey).digest().subarray(0, TAG_BYTES);
  const prk = createHmac('sha256', STANZA_LABEL)
    .update(encapsulatedKey)
    .update(recipientHash)
    .digest();
  return new Uint8Array(prk.subarray(0, TAG_BYTES));
}

function fromBase64NoPad(text: string): Uint8Array {
  return new Uint8Array(Buffer.from(text, 'base64'));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/** A typage identity that opens this Mac's `p256tag` stanza through the Enclave. */
export class EnclaveIdentity implements Identity {
  constructor(
    private readonly enclave: Enclave,
    private readonly keyFile: string,
    private readonly publicKey: Uint8Array,
  ) {}

  async unwrapFileKey(stanzas: Stanza[]): Promise<Uint8Array | null> {
    for (const stanza of stanzas) {
      const [type, tag, enc] = stanza.args;
      if (type !== CLI_STANZA || tag === undefined || enc === undefined) continue;
      const encapsulatedKey = fromBase64NoPad(enc);
      if (!sameBytes(fromBase64NoPad(tag), stanzaTag(encapsulatedKey, this.publicKey))) continue;
      // oxlint-disable-next-line no-await-in-loop -- at most one stanza is ours; it prompts once
      return this.enclave.open(this.keyFile, encapsulatedKey, stanza.body);
    }
    return null;
  }
}

/** The vault identity as a slot file for this Mac's key. Needs only the public key: no prompt. */
export function wrapForSlot(publicKey: Uint8Array, identity: string): Promise<Uint8Array> {
  const e = new Encrypter();
  e.addRecipient(tagRecipient(publicKey));
  return e.encrypt(identity);
}

/** Opens a slot file with this Mac's key (one prompt). Returns the vault identity. */
export async function openSlot(
  enclave: Enclave,
  keyFile: string,
  slot: Uint8Array,
): Promise<string> {
  const publicKey = await enclave.publicKey(keyFile);
  const d = new Decrypter();
  d.addIdentity(new EnclaveIdentity(enclave, keyFile, publicKey));
  try {
    return await d.decrypt(slot, 'text');
  } catch (error) {
    if (error instanceof CliError) throw error;
    throw new CliError(
      'This Mac’s key doesn’t open its slot. Run keys logout, then keys login.',
      EXIT.locked,
    );
  }
}
