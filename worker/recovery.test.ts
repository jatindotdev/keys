import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPlatformProxy } from 'wrangler';

import {
  type ApiError,
  fileKey,
  MAX_RECOVERY_WRAP_BYTES,
  type ObjectInfo,
  RECOVERY_KEY,
  RECOVERY_PATH,
  type RecoverySwap,
  RETIRED_DAYS,
  RETIRED_PREFIX,
  slotKey,
  vaultKey,
  waitingRecoveryKey,
} from '../shared/objects';
import { sha256Hex } from '../shared/sha256';
import { app, type Bindings } from './app';

/** The recovery wrap's rules, against Cloudflare's own local R2 (workerd), in memory. */

const ID = '0123456789abcdefghjkmnpqrs';
const OTHER_ID = '1123456789abcdefghjkmnpqrs';
const SERVICE = { 'cf-access-client-id': 'cli.access' };
const MS_PER_DAY = 24 * 60 * 60 * 1000;
const START_TIMEOUT_MS = 30_000;

let bucket: R2Bucket;
let dispose: () => Promise<void>;
let background: Promise<unknown>[] = [];

beforeAll(async () => {
  const proxy = await getPlatformProxy<{ VAULT: R2Bucket }>({
    configPath: 'worker/test/r2.wrangler.json',
    persist: false,
  });
  bucket = proxy.env.VAULT;
  dispose = proxy.dispose;
}, START_TIMEOUT_MS);

afterAll(() => dispose());

beforeEach(async () => {
  background = [];
  const { objects } = await bucket.list();
  await Promise.all(objects.map(({ key }) => bucket.delete(key)));
});

function wrap(name: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(`age-encryption.org/v1\n-> scrypt ${name}\n--- ${name}`);
}

async function send(path: string, init: RequestInit = {}, vault: R2Bucket = bucket) {
  const bindings: Bindings = {
    VAULT: vault,
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- never reached
    ASSETS: { fetch: async () => new Response('page') } as unknown as Fetcher,
    ACCESS_TEAM_DOMAIN: '',
    ACCESS_AUD: '',
    DEV_SKIP_ACCESS: '1',
  };
  return app.request(path, init, bindings, {
    waitUntil: (work: Promise<unknown>) => void background.push(work),
    passThroughOnException: () => undefined,
    props: {},
  });
}

function put(key: string, body: Uint8Array<ArrayBuffer>, headers: Record<string, string> = {}) {
  return send(`/api/objects/${key}`, {
    method: 'PUT',
    body,
    headers: { ...headers, 'content-length': String(body.length) },
  });
}

async function swap(body: unknown, headers: Record<string, string> = {}, vault?: R2Bucket) {
  return send(RECOVERY_PATH, { method: 'PUT', body: JSON.stringify(body), headers }, vault);
}

async function swapOf(from: string, next: Uint8Array, old: Uint8Array): Promise<RecoverySwap> {
  return { from, sha256: await sha256Hex(next), replaces: await sha256Hex(old) };
}

async function text(key: string): Promise<string | undefined> {
  return (await bucket.get(key))?.text();
}

async function names(prefix = ''): Promise<string[]> {
  return (await bucket.list({ prefix })).objects.map(({ key }) => key);
}

async function errorOf(response: Response): Promise<ApiError> {
  return (await response.json<{ error: ApiError }>()).error;
}

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const OLD = wrap('old');
const NEW = wrap('new');
const NEW_KEY = waitingRecoveryKey(ID);

async function halfDone() {
  await bucket.put(RECOVERY_KEY, OLD);
  await bucket.put(NEW_KEY, NEW);
}

/** The bucket, with `before` run ahead of every call of one method. */
function intercept(method: 'put' | 'get', before: (key: string) => Promise<void>): R2Bucket {
  return new Proxy(bucket, {
    get(target, name) {
      const value: unknown = Reflect.get(target, name);
      if (typeof value !== 'function') return value;
      if (name !== method) return value.bind(target);
      return async (key: string, ...rest: unknown[]) => {
        await before(key);
        return Reflect.apply(value, target, [key, ...rest]);
      };
    },
  });
}

describe('swapping the recovery wrap', () => {
  it('puts the waiting wrap in place, removes it and keeps the old one', async () => {
    await halfDone();
    expect((await swap(await swapOf(NEW_KEY, NEW, OLD))).status).toBe(204);
    expect(await text(RECOVERY_KEY)).toBe(decode(NEW));
    const kept = await names(RETIRED_PREFIX);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toContain((await sha256Hex(OLD)).slice(0, 16));
    expect(await text(kept[0] ?? '')).toBe(decode(OLD));
    expect(await names('recovery/')).toEqual([]);
  });

  it('says yes to the same request again, and keeps no second copy', async () => {
    await halfDone();
    const body = await swapOf(NEW_KEY, NEW, OLD);
    expect((await swap(body)).status).toBe(204);
    expect((await swap(body)).status).toBe(204);
    expect(await text(RECOVERY_KEY)).toBe(decode(NEW));
    expect(await names(RETIRED_PREFIX)).toHaveLength(1);
  });

  it('says yes to both of two identical requests at once, and keeps one copy', async () => {
    for (let round = 0; round < 20; round++) {
      await halfDone();
      const body = await swapOf(NEW_KEY, NEW, OLD);
      const answers = await Promise.all([swap(body), swap(body), swap(body)]);
      expect(answers.map(({ status }) => status)).toEqual([204, 204, 204]);
      expect(await text(RECOVERY_KEY)).toBe(decode(NEW));
      expect(await names('recovery/')).toEqual([]);
      const kept = await names(RETIRED_PREFIX);
      expect(kept).toHaveLength(1);
      expect(await text(kept[0] ?? '')).toBe(decode(OLD));
      await bucket.delete(kept);
    }
  });

  it('keeps the old wrap when the new one is undone during the swap', async () => {
    await halfDone();
    const undoing = intercept('put', async (key) => {
      if (key.startsWith(RETIRED_PREFIX))
        await send(`/api/objects/${NEW_KEY}`, { method: 'DELETE' });
    });
    const response = await swap(await swapOf(NEW_KEY, NEW, OLD), {}, undoing);
    expect(response.status).toBe(404);
    expect(await names()).toEqual([RECOVERY_KEY]);
    expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
  });

  it('refuses an old request once the key was replaced again', async () => {
    await halfDone();
    const first = await swapOf(NEW_KEY, NEW, OLD);
    await swap(first);
    const third = wrap('third');
    const thirdKey = waitingRecoveryKey(OTHER_ID);
    await put(thirdKey, third);
    expect((await swap(await swapOf(thirdKey, third, NEW))).status).toBe(204);
    await put(NEW_KEY, NEW);
    const replayed = await swap(first);
    expect(replayed.status).toBe(409);
    expect(await errorOf(replayed)).toBe('changed');
    expect(await text(RECOVERY_KEY)).toBe(decode(third));
  });

  it('lets one of two swaps at once win, every time', async () => {
    const otherKey = waitingRecoveryKey(OTHER_ID);
    const other = wrap('other');
    for (let round = 0; round < 10; round++) {
      await halfDone();
      await bucket.put(otherKey, other);
      const bodies = [await swapOf(NEW_KEY, NEW, OLD), await swapOf(otherKey, other, OLD)];
      const answers = await Promise.all(bodies.map((body) => swap(body)));
      expect(answers.map(({ status }) => status).toSorted((a, b) => a - b)).toEqual([204, 409]);
      const winner = answers[0]?.status === 204 ? NEW : other;
      expect(await text(RECOVERY_KEY)).toBe(decode(winner));
    }
  });

  it('loses to a swap that lands after it read the old wrap', async () => {
    await halfDone();
    const racing = intercept('put', async (key) => {
      if (key === RECOVERY_KEY) await bucket.put(RECOVERY_KEY, wrap('theirs'));
    });
    const response = await swap(await swapOf(NEW_KEY, NEW, OLD), {}, racing);
    expect(response.status).toBe(409);
    expect(await text(RECOVERY_KEY)).toBe(decode(wrap('theirs')));
    expect(await text(NEW_KEY)).toBe(decode(NEW));
  });

  it('swaps nothing when the old wrap can’t be kept', async () => {
    await halfDone();
    const failing = new Proxy(bucket, {
      get(target, name) {
        if (name === 'put') return () => Promise.reject(new Error('R2 is down'));
        const value: unknown = Reflect.get(target, name);
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const quiet = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const response = await swap(await swapOf(NEW_KEY, NEW, OLD), {}, failing);
    quiet.mockRestore();
    expect(response.status).toBe(500);
    expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
    expect(await text(NEW_KEY)).toBe(decode(NEW));
  });

  it('refuses bytes that aren’t a recovery wrap', async () => {
    const big = new Uint8Array(MAX_RECOVERY_WRAP_BYTES + 1);
    big.set(NEW);
    const passkeyWrap = new TextEncoder().encode('age-encryption.org/v1\n-> fido2prf x\n---');
    for (const junk of [new Uint8Array(), new TextEncoder().encode('junk'), passkeyWrap, big]) {
      await bucket.put(RECOVERY_KEY, OLD);
      await bucket.put(NEW_KEY, junk);
      const response = await swap(await swapOf(NEW_KEY, junk, OLD));
      expect(response.status).toBe(400);
      expect(await errorOf(response)).toBe('bad-wrap');
      expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
    }
    expect(await names(RETIRED_PREFIX)).toEqual([]);
  });

  it('refuses a waiting wrap that is missing or not the one that was opened', async () => {
    await bucket.put(RECOVERY_KEY, OLD);
    const body = await swapOf(NEW_KEY, NEW, OLD);
    expect((await swap(body)).status).toBe(404);
    await bucket.put(NEW_KEY, wrap('swapped'));
    expect((await swap(body)).status).toBe(409);
    expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
  });

  it('refuses a malformed request, and one with no recovery wrap in place', async () => {
    await bucket.put(NEW_KEY, NEW);
    const body = await swapOf(NEW_KEY, NEW, OLD);
    expect((await swap(body)).status).toBe(409);
    expect((await swap({ ...body, from: slotKey(ID) })).status).toBe(400);
    expect((await swap({ ...body, from: vaultKey(1) })).status).toBe(400);
    expect((await swap({ ...body, sha256: 'x' })).status).toBe(400);
    expect((await swap('nothing')).status).toBe(400);
  });
});

describe('creating the first recovery wrap', () => {
  it('never takes the place of one that is there', async () => {
    await bucket.put(RECOVERY_KEY, OLD);
    const response = await put(RECOVERY_KEY, NEW);
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toBe('exists');
    expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
    expect(await names()).toEqual([RECOVERY_KEY]);
  });

  it('lets one of two at once win, every time, and the same one sent twice lands once', async () => {
    for (let round = 0; round < 20; round++) {
      const [mine, theirs] = await Promise.all([put(RECOVERY_KEY, NEW), put(RECOVERY_KEY, OLD)]);
      expect([mine.status, theirs.status].toSorted((a, b) => a - b)).toEqual([201, 409]);
      expect(await text(RECOVERY_KEY)).toBe(decode(mine.status === 201 ? NEW : OLD));
      const again = await Promise.all([put(RECOVERY_KEY, NEW), put(RECOVERY_KEY, NEW)]);
      expect(again.map(({ status }) => status)).toEqual([409, 409]);
      await bucket.delete(RECOVERY_KEY);
    }
  });

  it('loses to one that lands during the request, and to a swap', async () => {
    const racing = intercept('put', async (key) => {
      if (key === RECOVERY_KEY) await bucket.put(RECOVERY_KEY, OLD);
    });
    const init = {
      method: 'PUT',
      body: NEW,
      headers: { 'content-length': String(NEW.length) },
    };
    expect((await send(`/api/objects/${RECOVERY_KEY}`, init, racing)).status).toBe(409);
    expect(await text(RECOVERY_KEY)).toBe(decode(OLD));
    await bucket.put(NEW_KEY, NEW);
    const body = await swapOf(NEW_KEY, NEW, OLD);
    const [swapped, created] = await Promise.all([swap(body), put(RECOVERY_KEY, wrap('third'))]);
    expect([swapped.status, created.status]).toEqual([204, 409]);
    expect(await text(RECOVERY_KEY)).toBe(decode(NEW));
  });

  it('refuses bytes that aren’t a recovery wrap, in place or waiting', async () => {
    const big = new Uint8Array(MAX_RECOVERY_WRAP_BYTES + 1);
    big.set(NEW);
    const passkeyWrap = new TextEncoder().encode('age-encryption.org/v1\n-> fido2prf x\n---');
    for (const junk of [new Uint8Array(), new TextEncoder().encode('junk'), passkeyWrap, big]) {
      for (const key of [RECOVERY_KEY, NEW_KEY]) {
        const response = await put(key, junk);
        expect(response.status).toBe(400);
        expect(await errorOf(response)).toBe('bad-wrap');
      }
    }
    expect(await names()).toEqual([]);
  });
});

describe('who may touch a recovery wrap', () => {
  it('a service token can’t create, swap or remove one', async () => {
    expect((await put(RECOVERY_KEY, OLD, SERVICE)).status).toBe(403);
    expect((await put(NEW_KEY, NEW, SERVICE)).status).toBe(403);
    await halfDone();
    const answers = [
      await swap(await swapOf(NEW_KEY, NEW, OLD), SERVICE),
      await send(`/api/objects/${NEW_KEY}`, { method: 'DELETE', headers: SERVICE }),
      await send(`/api/objects/${RECOVERY_KEY}`, { method: 'DELETE', headers: SERVICE }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([403, 403, 403]);
    expect(await names()).toEqual([RECOVERY_KEY, NEW_KEY]);
  });

  it('a person creates each once, and removes a waiting one only while another is in place', async () => {
    expect((await put(NEW_KEY, NEW)).status).toBe(201);
    const refused = await send(`/api/objects/${NEW_KEY}`, { method: 'DELETE' });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe('last-recovery');
    expect((await put(RECOVERY_KEY, OLD)).status).toBe(201);
    expect((await put(RECOVERY_KEY, NEW)).status).toBe(409);
    expect((await send(`/api/objects/${NEW_KEY}`, { method: 'DELETE' })).status).toBe(204);
    expect((await send(`/api/objects/${RECOVERY_KEY}`, { method: 'DELETE' })).status).toBe(400);
    expect(await names()).toEqual([RECOVERY_KEY]);
  });
});

describe('replaced recovery wraps', () => {
  const callers: [string, Record<string, string>][] = [
    ['a person', {}],
    ['a service token', SERVICE],
  ];

  it.each(callers)('%s can’t list, read, write or remove them', async (_who, headers) => {
    await halfDone();
    await swap(await swapOf(NEW_KEY, NEW, OLD));
    const [kept = ''] = await names(RETIRED_PREFIX);
    expect(kept).not.toBe('');
    for (const prefix of ['', 'r', 'retired', RETIRED_PREFIX, kept]) {
      const response = await send(`/api/objects?prefix=${encodeURIComponent(prefix)}`, { headers });
      const { objects } = await response.json<{ objects: ObjectInfo[] }>();
      expect(objects.filter(({ key }) => key.startsWith('retired'))).toEqual([]);
    }
    for (const path of [kept, encodeURIComponent(kept), kept.replace('retired', '%72etired')]) {
      const url = `/api/objects/${path}`;
      expect((await send(url, { headers })).status).toBe(404);
      expect((await send(url, { method: 'HEAD', headers })).status).toBe(404);
      expect((await send(url, { method: 'DELETE', headers })).ok).toBe(false);
      const body = new Uint8Array([1]);
      const written = await send(url, {
        method: 'PUT',
        body,
        headers: { ...headers, 'content-length': '1' },
      });
      expect(written.ok).toBe(false);
    }
    const from = await swap({ ...(await swapOf(NEW_KEY, OLD, NEW)), from: kept }, headers);
    expect(from.ok).toBe(false);
    expect(await text(kept)).toBe(decode(OLD));
  });

  it('go with the first listing after the days are over, and nothing else does', async () => {
    await halfDone();
    await swap(await swapOf(NEW_KEY, NEW, OLD));
    await bucket.put(slotKey(ID), OLD);
    await bucket.put(fileKey(ID), OLD);
    const others = (await names()).filter((key) => !key.startsWith(RETIRED_PREFIX));
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now');
    const listAt = async (time: number) => {
      clock.mockReturnValue(time);
      expect((await send('/api/objects?prefix=keys/')).status).toBe(200);
      await Promise.all(background);
    };
    try {
      await listAt(now + RETIRED_DAYS * MS_PER_DAY - MS_PER_DAY / 24);
      expect(await names(RETIRED_PREFIX)).toHaveLength(1);
      await listAt(now + RETIRED_DAYS * MS_PER_DAY + MS_PER_DAY / 24);
      expect(await names(RETIRED_PREFIX)).toEqual([]);
      expect(await names()).toEqual(others);
    } finally {
      clock.mockRestore();
    }
  });

  it('every swap keeps its own copy', async () => {
    await bucket.put(RECOVERY_KEY, OLD);
    let current = OLD;
    for (const name of ['junk one', 'junk two', 'junk three']) {
      const next = wrap(name);
      await bucket.put(NEW_KEY, next);
      expect((await swap(await swapOf(NEW_KEY, next, current))).status).toBe(204);
      current = next;
    }
    const kept = await Promise.all((await names(RETIRED_PREFIX)).map(text));
    expect(kept).toHaveLength(3);
    expect(kept).toContain(decode(OLD));
  });
});
