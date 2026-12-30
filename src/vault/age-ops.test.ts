import { base64nopad } from '@scure/base';
import { Decrypter } from 'age-encryption';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ageOps, DamagedFileError } from './age-ops';

const { identity, recipient } = await ageOps.generateIdentity();
const plain = new TextEncoder().encode('{"format": 2}');
const file = await ageOps.encrypt(recipient, plain);
const text = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);
const bytes = (value: string) => Uint8Array.from(value, (c) => c.charCodeAt(0));

async function failure(data: Uint8Array): Promise<unknown> {
  return ageOps.decrypt(identity, data).then(
    () => 'opened',
    (error: unknown) => error,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('decrypt', () => {
  it('opens a whole file', async () => {
    expect(await ageOps.decrypt(identity, file)).toEqual(plain);
  });

  it('calls a file changed at any byte damaged', async () => {
    for (const bits of [0x01, 0x80, 0xff, 0x2a]) {
      const all = Array.from(file, (byte, i) => {
        const changed = new Uint8Array(file);
        changed[i] = byte ^ bits;
        return failure(changed);
      });
      // oxlint-disable-next-line no-await-in-loop
      for (const error of await Promise.all(all)) expect(error).toBeInstanceOf(DamagedFileError);
    }
  });

  it('calls a file cut short at any byte damaged', async () => {
    const all = Array.from(file, (_, i) => failure(file.slice(0, i)));
    for (const error of await Promise.all(all)) expect(error).toBeInstanceOf(DamagedFileError);
  });

  it('calls a file over one chunk that is cut or extended damaged', async () => {
    const chunk = 64 * 1024;
    const big = await ageOps.encrypt(recipient, new Uint8Array(chunk));
    const extended = new Uint8Array([...big, ...new Uint8Array(16)]);
    for (const data of [big.slice(0, -chunk), big.slice(0, -1), extended]) {
      // oxlint-disable-next-line no-await-in-loop
      expect(await failure(data)).toBeInstanceOf(DamagedFileError);
    }
  });

  it('keeps the reason in a browser, where Response hides a stream’s error', async () => {
    vi.stubGlobal(
      'Response',
      class {
        arrayBuffer() {
          return Promise.reject(new TypeError('Failed to fetch'));
        }
      },
    );
    expect(await ageOps.decrypt(identity, file)).toEqual(plain);
    expect(await failure(file.slice(0, -1))).toBeInstanceOf(DamagedFileError);
  });

  it('calls a file for another key damaged', async () => {
    const other = await ageOps.generateIdentity();
    expect(await failure(await ageOps.encrypt(other.recipient, plain))).toBeInstanceOf(
      DamagedFileError,
    );
  });

  it('calls a key share no key can use damaged', async () => {
    const zero = base64nopad.encode(new Uint8Array(32));
    const crafted = bytes(text(file).replace(/-> X25519 \S+/, `-> X25519 ${zero}`));
    expect(await failure(crafted)).toBeInstanceOf(DamagedFileError);
  });

  it.each([
    new RangeError('Array buffer allocation failed'),
    new RangeError('invalid tag'),
    new Error('something new'),
    new DOMException('The operation failed.', 'OperationError'),
  ])('passes on %s as it came', async (error) => {
    vi.spyOn(Decrypter.prototype, 'decrypt').mockRejectedValue(error);
    expect(await failure(file)).toBe(error);
  });
});
