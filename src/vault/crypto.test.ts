import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DamagedFileError } from './age-ops';
import { type CryptoFailure, type CryptoRequest, CryptoStoppedError, WorkerCrypto } from './crypto';

/** A worker that answers as the test says. */
class FakeWorker extends EventTarget {
  static answer: (request: CryptoRequest, worker: FakeWorker) => void;
  postMessage(request: CryptoRequest) {
    FakeWorker.answer(request, this);
  }
}

const failWith = (error: CryptoFailure) => (request: CryptoRequest, worker: FakeWorker) =>
  queueMicrotask(() =>
    worker.dispatchEvent(
      new MessageEvent('message', { data: { id: request.id, ok: false, error } }),
    ),
  );

const decrypt = () => new WorkerCrypto().decrypt('identity', new Uint8Array([1]));

beforeEach(() => vi.stubGlobal('Worker', FakeWorker));
afterEach(() => vi.unstubAllGlobals());

describe('errors from the crypto worker', () => {
  it('keep "the file is damaged" as a type', async () => {
    FakeWorker.answer = failWith({ name: 'DamagedFileError', message: 'x', damaged: true });
    await expect(decrypt()).rejects.toBeInstanceOf(DamagedFileError);
  });

  it('never turn another error into damage, whatever it says', async () => {
    FakeWorker.answer = failWith({ name: 'RangeError', message: 'invalid tag', damaged: false });
    const error = await decrypt().catch((caught: unknown) => caught);
    expect(error).not.toBeInstanceOf(DamagedFileError);
    expect(error).toMatchObject({ name: 'RangeError' });
  });

  it('reject when the request can’t be sent', async () => {
    const failure = new DOMException('Out of memory', 'DataCloneError');
    FakeWorker.answer = () => {
      throw failure;
    };
    await expect(decrypt()).rejects.toBe(failure);
  });

  it.each(['error', 'messageerror'])('reject on the worker’s %s event', async (type) => {
    FakeWorker.answer = (_request, worker) =>
      queueMicrotask(() => worker.dispatchEvent(new Event(type)));
    await expect(decrypt()).rejects.toBeInstanceOf(CryptoStoppedError);
  });
});
