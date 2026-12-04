import { describe, expect, it } from 'vitest';

import { fileKey, slotKey, vaultKey, RECOVERY_KEY } from '../shared/objects';
import { app, type Bindings } from './app';

const ID = '0123456789abcdefghjkmnpqrs';

/** Just enough of R2 for the API: create-only puts, list, get, delete. */
function fakeBucket() {
  const store = new Map<string, Uint8Array>();
  return {
    store,
    bucket: {
      async put(key: string, body: ArrayBuffer, options?: { onlyIf?: Headers }) {
        if (options?.onlyIf?.get('if-none-match') === '*' && store.has(key)) return null;
        store.set(key, new Uint8Array(body));
        return { size: body.byteLength, uploaded: new Date(0) };
      },
      async get(key: string) {
        const bytes = store.get(key);
        return bytes ? { body: bytes, httpEtag: '"e"' } : null;
      },
      async list({ prefix }: { prefix: string }) {
        const objects = [...store.entries()]
          .filter(([key]) => key.startsWith(prefix))
          .map(([key, bytes]) => ({ key, size: bytes.byteLength, uploaded: new Date(0) }));
        return { objects, truncated: false };
      },
      async delete(key: string) {
        store.delete(key);
      },
    },
  };
}

function env(bucket: unknown, overrides: Partial<Bindings> = {}): Bindings {
  return {
    VAULT: bucket as R2Bucket,
    ASSETS: { fetch: async () => new Response('page') } as unknown as Fetcher,
    ACCESS_TEAM_DOMAIN: '',
    ACCESS_AUD: '',
    DEV_SKIP_ACCESS: '1',
    ...overrides,
  };
}

function put(key: string, body: string, bindings: Bindings) {
  return app.request(
    `/api/objects/${key}`,
    { method: 'PUT', body, headers: { 'content-length': String(body.length) } },
    bindings,
  );
}

describe('storage API', () => {
  it('creates an object once and refuses to overwrite it', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    expect((await put(vaultKey(1), 'first', bindings)).status).toBe(201);
    expect((await put(vaultKey(1), 'second', bindings)).status).toBe(409);
    expect(new TextDecoder().decode(store.get(vaultKey(1)))).toBe('first');
  });

  it('refuses names outside the layout', async () => {
    const { bucket } = fakeBucket();
    expect((await put('vault/1.age', 'x', env(bucket))).status).toBe(400);
    expect((await put('keys/other.json', 'x', env(bucket))).status).toBe(400);
    expect((await put(fileKey(ID), 'x', env(bucket))).status).toBe(201);
    expect((await put(RECOVERY_KEY, 'x', env(bucket))).status).toBe(201);
  });

  it('deletes passkey slots only', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    await put(slotKey(ID), 'slot', bindings);
    await put(RECOVERY_KEY, 'recovery', bindings);
    await put(vaultKey(1), 'vault', bindings);
    expect(
      (await app.request(`/api/objects/${slotKey(ID)}`, { method: 'DELETE' }, bindings)).status,
    ).toBe(204);
    expect(
      (await app.request(`/api/objects/${RECOVERY_KEY}`, { method: 'DELETE' }, bindings)).status,
    ).toBe(400);
    expect(
      (await app.request(`/api/objects/${vaultKey(1)}`, { method: 'DELETE' }, bindings)).status,
    ).toBe(400);
    expect(store.has(RECOVERY_KEY)).toBe(true);
  });

  it('lists by prefix', async () => {
    const { bucket } = fakeBucket();
    const bindings = env(bucket);
    await put(vaultKey(1), 'a', bindings);
    await put(vaultKey(2), 'b', bindings);
    await put(fileKey(ID), 'c', bindings);
    const response = await app.request('/api/objects?prefix=vault/', {}, bindings);
    const { objects } = await response.json<{ objects: { key: string }[] }>();
    expect(objects.map((o) => o.key)).toEqual([vaultKey(1), vaultKey(2)]);
  });

  it('refuses everything without Access, pages included', async () => {
    const { bucket } = fakeBucket();
    const bindings = env(bucket, {
      DEV_SKIP_ACCESS: undefined,
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
    });
    expect((await app.request('/api/objects', {}, bindings)).status).toBe(401);
    expect((await app.request('/', {}, bindings)).status).toBe(401);
  });

  it('serves pages with the strict content security policy', async () => {
    const { bucket } = fakeBucket();
    const response = await app.request('/', {}, env(bucket));
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});
