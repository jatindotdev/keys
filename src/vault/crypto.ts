import { type AgeOps, DamagedFileError } from './age-ops';

/**
 * The slow crypto, off the main thread. scrypt at the recovery work factor takes
 * about a second, and big attached files take a while to encrypt; both would
 * freeze the UI on the page. WebAuthn can't run in a worker, so passkey unwraps
 * stay on the page (`passkeys.ts`) and only hand the resulting identity here.
 *
 * The worker is stateless: the identity travels with each call and the worker
 * keeps nothing, so `lock()` on the page is all it takes to forget it.
 */
export type VaultCrypto = AgeOps;

export type CryptoOp = keyof AgeOps;

export type CryptoRequest = {
  [K in CryptoOp]: { id: number; op: K; args: Parameters<AgeOps[K]> };
}[CryptoOp];

export type CryptoResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: CryptoFailure };

/** An error on its way out of the worker. `damaged`: it was a `DamagedFileError`. */
export interface CryptoFailure {
  name: string;
  message: string;
  damaged: boolean;
}

function toError({ name, message, damaged }: CryptoFailure): Error {
  if (damaged) return new DamagedFileError();
  const error = new Error(message);
  error.name = name;
  return error;
}

/** The worker died before it answered: says nothing about the bytes it was given. */
export class CryptoStoppedError extends Error {
  override name = 'CryptoStoppedError';
  constructor() {
    super('The crypto worker stopped. Reload Keys.');
  }
}

interface Pending {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

/** `VaultCrypto` backed by `crypto.worker.ts`. The worker starts on first use. */
export class WorkerCrypto implements VaultCrypto {
  private worker: Worker | undefined;
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./crypto.worker.ts', import.meta.url), { type: 'module' });
    worker.addEventListener('message', (event: MessageEvent<CryptoResponse>) => {
      const response = event.data;
      const waiting = this.pending.get(response.id);
      if (!waiting) return;
      this.pending.delete(response.id);
      if (response.ok) {
        waiting.resolve(response.result);
      } else {
        waiting.reject(toError(response.error));
      }
    });
    const stop = () => {
      for (const waiting of this.pending.values()) {
        waiting.reject(new CryptoStoppedError());
      }
      this.pending.clear();
      this.worker = undefined;
    };
    worker.addEventListener('error', stop);
    // An answer the page couldn't read: nobody can tell whose it was.
    worker.addEventListener('messageerror', stop);
    this.worker = worker;
    return worker;
  }

  private call<K extends CryptoOp>(
    op: K,
    ...args: Parameters<AgeOps[K]>
  ): Promise<Awaited<ReturnType<AgeOps[K]>>> {
    const worker = this.start();
    const id = this.nextId++;
    const reply = new Promise<unknown>((resolve, reject) => {
      worker.postMessage({ id, op, args }, []);
      this.pending.set(id, { resolve, reject });
    });
    // The worker runs the same `ageOps[op]`, so the reply has that op's result type.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    return reply as Promise<Awaited<ReturnType<AgeOps[K]>>>;
  }

  generateIdentity() {
    return this.call('generateIdentity');
  }

  recipientOf(identity: string) {
    return this.call('recipientOf', identity);
  }

  encrypt(recipient: string, data: Uint8Array) {
    return this.call('encrypt', recipient, data);
  }

  decrypt(identity: string, data: Uint8Array) {
    return this.call('decrypt', identity, data);
  }

  wrapWithPassphrase(passphrase: string, secret: string, logN: number) {
    return this.call('wrapWithPassphrase', passphrase, secret, logN);
  }

  unwrapWithPassphrase(passphrase: string, data: Uint8Array) {
    return this.call('unwrapWithPassphrase', passphrase, data);
  }
}
