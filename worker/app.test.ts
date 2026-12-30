import { describe, expect, it, vi } from 'vitest';

import { fileKey, slotKey, vaultKey, RECOVERY_KEY } from '../shared/objects';
import { isAppVersion, VAULT_FORMAT } from '../shared/version';
import { app, type Bindings } from './app';

/** How a file encrypted to a passphrase starts. */
const RECOVERY_WRAP = 'age-encryption.org/v1\n-> scrypt salt 18\n--- mac';
const ID = '0123456789abcdefghjkmnpqrs';

/** Just enough of R2 for the API: create-only puts, head, list, get, delete. */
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
      async head(key: string) {
        return store.has(key) ? { key } : null;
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

  it('creates a vault version only after the one before it', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    expect((await put(vaultKey(2), 'early', bindings)).status).toBe(409);
    expect(await (await put(vaultKey(2), 'early', bindings)).json()).toEqual({
      error: 'no-previous',
    });
    expect((await put(vaultKey(1), 'v1', bindings)).status).toBe(201);
    expect((await put(vaultKey(2), 'v2', bindings)).status).toBe(201);
    expect((await put(vaultKey(4), 'gap', bindings)).status).toBe(409);
    expect([...store.keys()].toSorted((a, b) => a.localeCompare(b))).toEqual([
      vaultKey(1),
      vaultKey(2),
    ]);
  });

  it('refuses the jump to the last version number that would freeze saving', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    await put(vaultKey(1), 'v1', bindings);
    expect((await put('vault/99999999.age', 'junk', bindings)).status).toBe(409);
    expect((await put('vault/100000000.age', 'junk', bindings)).status).toBe(400);
    expect((await put('vault/00000000.age', 'junk', bindings)).status).toBe(400);
    expect(store.has('vault/99999999.age')).toBe(false);
    expect((await put(vaultKey(2), 'v2', bindings)).status).toBe(201);
  });

  it('gives one winner when two writers race for the same version', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    await put(vaultKey(1), 'v1', bindings);
    const results = await Promise.all([
      put(vaultKey(2), 'a', bindings),
      put(vaultKey(2), 'b', bindings),
    ]);
    expect(results.map((r) => r.status).toSorted((a, b) => a - b)).toEqual([201, 409]);
    expect(store.has(vaultKey(2))).toBe(true);
  });

  it('refuses names outside the layout', async () => {
    const { bucket } = fakeBucket();
    expect((await put('vault/1.age', 'x', env(bucket))).status).toBe(400);
    expect((await put('keys/other.json', 'x', env(bucket))).status).toBe(400);
    expect((await put(fileKey(ID), 'x', env(bucket))).status).toBe(201);
    expect((await put(RECOVERY_KEY, RECOVERY_WRAP, env(bucket))).status).toBe(201);
  });

  it('deletes passkey slots only', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    await put(slotKey(ID), 'slot', bindings);
    await put(RECOVERY_KEY, RECOVERY_WRAP, bindings);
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

  it('lets a person and a service token read and create, and only a person delete', async () => {
    const callers: Record<string, string>[] = [{}, { 'cf-access-client-id': 'cli.access' }];
    for (const headers of callers) {
      const { bucket, store } = fakeBucket();
      const bindings = env(bucket);
      const body = 'slot';
      const created = await app.request(
        `/api/objects/${slotKey(ID)}`,
        { method: 'PUT', body, headers: { ...headers, 'content-length': String(body.length) } },
        bindings,
      );
      expect(created.status).toBe(201);
      expect((await app.request('/api/objects?prefix=files/', { headers }, bindings)).status).toBe(
        200,
      );
      expect((await app.request(`/api/objects/${slotKey(ID)}`, { headers }, bindings)).status).toBe(
        200,
      );
      expect((await app.request('/', { headers }, bindings)).status).toBe(200);
      const deleted = await app.request(
        `/api/objects/${slotKey(ID)}`,
        { method: 'DELETE', headers },
        bindings,
      );
      const service = 'cf-access-client-id' in headers;
      expect(deleted.status).toBe(service ? 403 : 204);
      expect(store.has(slotKey(ID))).toBe(service);
    }
  });

  it('refuses a service token every delete, whatever the name', async () => {
    const { bucket, store } = fakeBucket();
    const bindings = env(bucket);
    const keys = [slotKey(ID), RECOVERY_KEY, vaultKey(1), fileKey(ID)];
    for (const key of keys) store.set(key, new Uint8Array([1]));
    for (const key of [...keys, 'keys/other.json']) {
      const response = await app.request(
        `/api/objects/${key}`,
        { method: 'DELETE', headers: { 'cf-access-client-id': 'cli.access' } },
        bindings,
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'person-only' });
    }
    expect([...store.keys()]).toEqual(keys);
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

  it('ignores DEV_SKIP_ACCESS away from localhost, and wherever Access is set', async () => {
    const { bucket } = fakeBucket();
    const local = env(bucket);
    const deployed = env(bucket, {
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect((await app.request('https://keys.example.com/api/objects', {}, local)).status).toBe(
        401,
      );
      expect((await app.request('https://keys.example.com/', {}, deployed)).status).toBe(401);
      expect((await app.request('http://localhost/api/objects', {}, deployed)).status).toBe(401);
      expect((await app.request('http://localhost/api/objects', {}, local)).status).toBe(200);
    } finally {
      warn.mockRestore();
    }
  });

  it('reports its build and vault format, behind Access', async () => {
    const { bucket } = fakeBucket();
    const response = await app.request('/api/version', {}, env(bucket));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body: unknown = await response.json();
    expect(isAppVersion(body)).toBe(true);
    expect(body).toEqual({ build: 'unknown', vaultFormat: VAULT_FORMAT });
    const closed = env(bucket, {
      DEV_SKIP_ACCESS: undefined,
      ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
      ACCESS_AUD: 'aud',
    });
    expect((await app.request('/api/version', {}, closed)).status).toBe(401);
  });

  it('serves pages with the strict content security policy', async () => {
    const { bucket } = fakeBucket();
    const response = await app.request('/', {}, env(bucket));
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
  });
});

describe('API headers', () => {
  const closed = {
    DEV_SKIP_ACCESS: undefined,
    ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com',
    ACCESS_AUD: 'aud',
  };

  it('are on every answer: data, errors, refusals and unknown paths', async () => {
    const { bucket } = fakeBucket();
    const bindings = env(bucket);
    await put(vaultKey(1), 'a', bindings);
    const broken = env({ list: () => Promise.reject(new Error('R2 is down')) });
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const answers: [number, Response][] = [
      [200, await app.request('/api/objects', {}, bindings)],
      [200, await app.request(`/api/objects/${vaultKey(1)}`, {}, bindings)],
      [200, await app.request('/api/version', {}, bindings)],
      [201, await put(vaultKey(2), 'b', bindings)],
      [204, await app.request(`/api/objects/${slotKey(ID)}`, { method: 'DELETE' }, bindings)],
      [404, await app.request('/api/nope', {}, bindings)],
      [401, await app.request('/api/objects', {}, env(bucket, closed))],
      [500, await app.request('/api/objects', {}, broken)],
    ];
    error.mockRestore();
    for (const [status, { status: actual, headers }] of answers) {
      expect(actual).toBe(status);
      expect(headers.get('content-security-policy')).toContain("default-src 'none'");
      expect(headers.get('x-content-type-options')).toBe('nosniff');
      expect(headers.get('referrer-policy')).toBe('no-referrer');
      expect(headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(headers.get('strict-transport-security')).toBe('max-age=31536000');
    }
    expect(answers[1]?.[1].headers.get('cache-control')).toBe('no-store');
  });

  it('leave an icon its own sandboxed policy', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    vi.stubGlobal(
      'fetch',
      async () => new Response(png, { headers: { 'content-type': 'image/png' } }),
    );
    try {
      const context = { waitUntil: () => undefined, passThroughOnException: () => undefined };
      const response = await app.request(
        '/api/icon?domain=site.com',
        {},
        env(fakeBucket().bucket),
        context as unknown as ExecutionContext,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('content-security-policy')).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('leave the page its own policy, with the same https rule', async () => {
    const response = await app.request('/', {}, env(fakeBucket().bucket));
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(response.headers.get('cross-origin-resource-policy')).toBeNull();
    expect(response.headers.get('strict-transport-security')).toBe('max-age=31536000');
  });
});

/** Assets the way Cloudflare's asset handling answers: revalidate everything. */
function assets(contentType: string, status = 200) {
  return {
    fetch: async () =>
      new Response(status === 304 ? null : 'x', {
        status,
        headers: {
          'content-type': contentType,
          'cache-control': 'public, max-age=0, must-revalidate',
        },
      }),
  } as unknown as Fetcher;
}
const getAsset = (path: string, contentType: string, status?: number) =>
  app.request(path, {}, env(fakeBucket().bucket, { ASSETS: assets(contentType, status) }));

describe('cache rules', () => {
  it('never stores sw.js, so browsers with an old service worker get its removal', async () => {
    const response = await getAsset('/sw.js', 'text/javascript');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('revalidates pages on every load', async () => {
    for (const path of ['/', '/settings']) {
      const response = await getAsset(path, 'text/html; charset=utf-8');
      expect(response.headers.get('cache-control')).toBe('private, no-cache');
    }
  });

  it('keeps hashed build files for a year', async () => {
    for (const path of ['/assets/index-uEdhBS0R.js']) {
      const response = await getAsset(path, 'text/javascript');
      expect(response.headers.get('cache-control')).toBe('private, max-age=31536000, immutable');
    }
    const revalidated = await getAsset('/assets/index-uEdhBS0R.js', 'text/javascript', 304);
    expect(revalidated.headers.get('cache-control')).toContain('immutable');
  });

  it("leaves other files on the asset handling's revalidate rule", async () => {
    const response = await getAsset('/manifest.webmanifest', 'application/manifest+json');
    expect(response.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
  });
});
