import { describe, expect, it } from 'vitest';

import {
  ApiRequestError,
  ApiStorage,
  CiphertextCache,
  ConflictError,
  OfflineError,
} from './storage';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(respond: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return respond(url, init);
  }) as typeof fetch;
  return { calls, storage: new ApiStorage(fetcher) };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('ApiStorage', () => {
  it('lists by prefix without caching', async () => {
    const objects = [{ key: 'vault/00000001.age', size: 3, uploaded: '2026-12-04T00:00:00.000Z' }];
    const { calls, storage } = fakeFetch(() => json({ objects }));
    expect(await storage.list('vault/')).toEqual(objects);
    expect(calls[0]!.url).toBe('/api/objects?prefix=vault%2F');
    expect(calls[0]!.init?.cache).toBe('no-store');
  });

  it('gets bytes', async () => {
    const { calls, storage } = fakeFetch(() => new Response(new Uint8Array([1, 2, 3])));
    expect(await storage.get('keys/recovery.age')).toEqual(new Uint8Array([1, 2, 3]));
    expect(calls[0]!.url).toBe('/api/objects/keys/recovery.age');
  });

  it('puts bytes with PUT', async () => {
    const { calls, storage } = fakeFetch(() => json({}, 201));
    await storage.put('vault/00000002.age', new Uint8Array([9]));
    expect(calls[0]!.init?.method).toBe('PUT');
    const body = calls[0]!.init?.body as Blob;
    expect(new Uint8Array(await body.arrayBuffer())).toEqual(new Uint8Array([9]));
  });

  it('surfaces 409 as a typed conflict naming the key', async () => {
    const { storage } = fakeFetch(() => json({ error: 'exists' }, 409));
    const error = await storage
      .put('vault/00000002.age', new Uint8Array())
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).key).toBe('vault/00000002.age');
  });

  it('deletes a slot', async () => {
    const { calls, storage } = fakeFetch(() => new Response(null, { status: 204 }));
    await storage.delete('keys/0123456789abcdefghjkmnpqrs.age');
    expect(calls[0]!.init?.method).toBe('DELETE');
  });

  it('turns a network failure into OfflineError', async () => {
    const { storage } = fakeFetch(() => Promise.reject(new TypeError('Failed to fetch')));
    await expect(storage.list('')).rejects.toThrow(OfflineError);
  });

  it('carries the API error code', async () => {
    const { storage } = fakeFetch(() => json({ error: 'unauthorized' }, 401));
    const error = await storage.get('vault/00000001.age').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBe('unauthorized');
    expect((error as ApiRequestError).status).toBe(401);
  });

  it('copes with an error body that is not JSON', async () => {
    const { storage } = fakeFetch(() => new Response('<html>', { status: 502 }));
    const error = await storage.delete('keys/x.age').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiRequestError);
    expect((error as ApiRequestError).code).toBeUndefined();
  });
});

describe('CiphertextCache', () => {
  let n = 0;
  const fresh = () => new CiphertextCache(`storage-test-${n++}`);

  it('keeps the newest vault version only', async () => {
    const cache = fresh();
    await cache.putVault({ version: 3, bytes: new Uint8Array([3]) });
    await cache.putVault({ version: 2, bytes: new Uint8Array([2]) });
    expect(await cache.getVault()).toEqual({ version: 3, bytes: new Uint8Array([3]) });
    await cache.putVault({ version: 4, bytes: new Uint8Array([4]) });
    expect((await cache.getVault())?.version).toBe(4);
  });

  it('replaces the slot set', async () => {
    const cache = fresh();
    await cache.putSlots({ 'keys/a.age': new Uint8Array([1]), 'keys/b.age': new Uint8Array([2]) });
    await cache.putSlots({ 'keys/b.age': new Uint8Array([2]) });
    expect(Object.keys(await cache.getSlots())).toEqual(['keys/b.age']);
  });

  it('keeps passkey hints per relying party', async () => {
    const cache = fresh();
    const hint = { rpId: 'localhost', slotId: 's1', credentialId: 'AA', transports: [] };
    await cache.putHint(hint);
    await cache.putHint({ ...hint, transports: ['internal'] });
    await cache.putHint({ ...hint, rpId: 'keys.jatinkumar.dev' });
    expect(await cache.getHints('localhost')).toEqual([{ ...hint, transports: ['internal'] }]);
    await cache.removeHint('s1');
    expect(await cache.getHints('keys.jatinkumar.dev')).toEqual([]);
  });

  it('clears everything', async () => {
    const cache = fresh();
    await cache.putVault({ version: 1, bytes: new Uint8Array([1]) });
    await cache.clear();
    expect(await cache.getVault()).toBeUndefined();
    expect(await cache.getSlots()).toEqual({});
  });
});
