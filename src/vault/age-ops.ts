import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';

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

  decrypt(identity: string, data: Uint8Array): Promise<Uint8Array> {
    const d = new Decrypter();
    d.addIdentity(identity);
    return d.decrypt(data);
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
