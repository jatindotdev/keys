import { ageOps, DamagedFileError } from './age-ops';
import type { CryptoRequest, CryptoResponse } from './crypto';

/**
 * The crypto Web Worker: runs `ageOps` for `WorkerCrypto` and keeps no state.
 * Error messages from typage carry no secrets; they're passed back as is.
 */

/** The part of a dedicated worker's global scope this file uses (the client tsconfig has DOM types only). */
interface WorkerScope {
  addEventListener(type: 'message', listener: (event: MessageEvent<CryptoRequest>) => void): void;
  postMessage(message: CryptoResponse, transfer: Transferable[]): void;
}

declare const self: WorkerScope;

function run(request: CryptoRequest): Promise<unknown> {
  switch (request.op) {
    case 'generateIdentity':
      return ageOps.generateIdentity();
    case 'recipientOf':
      return ageOps.recipientOf(...request.args);
    case 'encrypt':
      return ageOps.encrypt(...request.args);
    case 'decrypt':
      return ageOps.decrypt(...request.args);
    case 'wrapWithPassphrase':
      return ageOps.wrapWithPassphrase(...request.args);
    case 'unwrapWithPassphrase':
      return ageOps.unwrapWithPassphrase(...request.args);
    default:
      return Promise.reject(new Error('Unknown crypto operation.'));
  }
}

async function handle(request: CryptoRequest): Promise<void> {
  try {
    const result = await run(request);
    const transfer =
      result instanceof Uint8Array && result.buffer instanceof ArrayBuffer ? [result.buffer] : [];
    self.postMessage({ id: request.id, ok: true, result }, transfer);
  } catch (error) {
    const { name, message } =
      error instanceof Error ? error : { name: 'Error', message: 'Crypto failed.' };
    const damaged = error instanceof DamagedFileError;
    self.postMessage({ id: request.id, ok: false, error: { name, message, damaged } }, []);
  }
}

self.addEventListener('message', (event) => {
  void handle(event.data);
});
