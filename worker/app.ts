import { Hono } from 'hono';

import { ICON_PATH } from '../shared/icons';
import {
  type ApiError,
  isDeletableKey,
  isHiddenKey,
  isPersonOnlyKey,
  isRecoverySwap,
  isWaitingRecoveryKey,
  isWritableKey,
  KEYS_PREFIX,
  MAX_OBJECT_BYTES,
  MAX_RECOVERY_WRAP_BYTES,
  type ObjectInfo,
  previousVaultKey,
  RECOVERY_KEY,
  RECOVERY_PATH,
  RETIRED_DAYS,
  RETIRED_ENDING_CHARS,
  RETIRED_PREFIX,
  retiredKey,
} from '../shared/objects';
import { sha256Hex } from '../shared/sha256';
import { type AppVersion, UNKNOWN_BUILD, VAULT_FORMAT, VERSION_PATH } from '../shared/version';
import { type AccessConfig, accessCaller, type Caller } from './access';
import { findIcon, forBrowser, iconResponse, publicHost } from './site-icon';

export interface Bindings extends AccessConfig {
  VAULT: R2Bucket;
  ASSETS: Fetcher;
}

/** Objects listed per R2 call (R2's own maximum). */
const LIST_PAGE = 1000;

function fail(error: ApiError) {
  return { error };
}

/**
 * The storage API. It only ever sees ciphertext. It lists, reads and creates
 * objects. For a signed-in person only, it deletes unlock slots and puts a new recovery
 * wrap in place of the old one, the one object it ever overwrites (`shared/objects.ts`).
 */
export const app = new Hono<{ Bindings: Bindings; Variables: { caller: Caller } }>();

/** For `/api`, which answers with data and never a page: nothing in it may run, load or be framed. */
const API_HEADERS: Record<string, string> = {
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-resource-policy': 'same-origin',
};

/**
 * A year of https only for this host. Not `includeSubDomains`: a self-hoster's other
 * hosts aren't ours to decide. Browsers ignore it over http, so local dev is unaffected.
 */
const HSTS = `max-age=${365 * 24 * 60 * 60}`;

/**
 * First, so refusals and errors get the headers too. An answer's own header wins: an
 * icon has a policy of its own (`iconResponse`).
 */
app.use('*', async (c, next) => {
  await next();
  c.res.headers.set('strict-transport-security', HSTS);
  if (!c.req.path.startsWith('/api/')) return;
  for (const [name, value] of Object.entries(API_HEADERS)) {
    if (!c.res.headers.has(name)) c.res.headers.set(name, value);
  }
});

/**
 * Every route needs a caller Access let in: a signed-in person or a service token
 * (the CLI). Both may read and create; only a person may delete, or touch a recovery wrap.
 */
app.use('*', async (c, next) => {
  const caller = await accessCaller(c.req.raw, c.env);
  if (!caller) return c.json(fail('unauthorized'), 401);
  c.set('caller', caller);
  return next();
});

const MS_PER_DAY = 24 * 60 * 60 * 1000;

/** Deletes replaced recovery wraps older than `RETIRED_DAYS`, by R2's own time for them. */
async function deleteExpiredRetired(bucket: R2Bucket): Promise<void> {
  const expired = Date.now() - RETIRED_DAYS * MS_PER_DAY;
  const { objects } = await bucket.list({ prefix: RETIRED_PREFIX, limit: LIST_PAGE });
  const old = objects.filter(({ uploaded }) => uploaded.getTime() <= expired);
  if (old.length > 0) await bucket.delete(old.map(({ key }) => key));
}

/** Every app and CLI lists `keys/`, so that listing also clears expired wraps, in the background. */
app.get('/api/objects', async (c) => {
  const prefix = c.req.query('prefix') ?? '';
  if (prefix === KEYS_PREFIX) {
    c.executionCtx.waitUntil(deleteExpiredRetired(c.env.VAULT).catch(() => undefined));
  }
  const objects: ObjectInfo[] = [];
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
    const page = await c.env.VAULT.list({ prefix, cursor, limit: LIST_PAGE });
    for (const o of page.objects) {
      if (isHiddenKey(o.key)) continue;
      objects.push({ key: o.key, size: o.size, uploaded: o.uploaded.toISOString() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return c.json({ objects }, 200, { 'cache-control': 'no-store' });
});

app.get('/api/objects/:key{.+}', async (c) => {
  const key = c.req.param('key');
  const object = isHiddenKey(key) ? null : await c.env.VAULT.get(key);
  if (!object) return c.json(fail('not-found'), 404);
  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      // The browser keeps no copy of the vault: every read comes from here.
      'cache-control': 'no-store',
      etag: object.httpEtag,
    },
  });
});

app.put('/api/objects/:key{.+}', async (c) => {
  const key = c.req.param('key');
  if (!isWritableKey(key)) return c.json(fail('bad-key'), 400);
  if (isPersonOnlyKey(key) && c.var.caller.kind !== 'person') {
    return c.json(fail('person-only'), 403);
  }
  const length = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(length) || length > MAX_OBJECT_BYTES) {
    return c.json(fail('too-large'), 413);
  }
  const body = await c.req.arrayBuffer();
  if (body.byteLength > MAX_OBJECT_BYTES) return c.json(fail('too-large'), 413);
  if (isPersonOnlyKey(key) && !looksLikeRecoveryWrap(body)) return c.json(fail('bad-wrap'), 400);
  // A vault version follows the one before it, so nobody can jump to the last
  // possible number and leave no name for the next save. Versions can't be
  // deleted through the API, so the check stays true once it passes.
  const previous = previousVaultKey(key);
  if (previous && !(await c.env.VAULT.head(previous))) return c.json(fail('no-previous'), 409);
  // Create only: R2 refuses the write when an object with this name exists, so two
  // devices racing for the same vault version, or both making the first recovery key,
  // can't both win.
  const written = await c.env.VAULT.put(key, body, {
    onlyIf: new Headers({ 'if-none-match': '*' }),
  });
  if (!written) return c.json(fail('exists'), 409);
  return c.json({ key, size: written.size, uploaded: written.uploaded.toISOString() }, 201);
});

/** Removing an unlock slot is done in Settings, so a service token never needs it. */
app.delete('/api/objects/:key{.+}', async (c) => {
  if (c.var.caller.kind !== 'person') return c.json(fail('person-only'), 403);
  const key = c.req.param('key');
  if (!isDeletableKey(key)) return c.json(fail('bad-key'), 400);
  if (isWaitingRecoveryKey(key) && !(await c.env.VAULT.head(RECOVERY_KEY))) {
    return c.json(fail('last-recovery'), 409);
  }
  await c.env.VAULT.delete(key);
  return c.body(null, 204);
});

/** How a file encrypted to a passphrase starts, which every recovery wrap is. */
const SCRYPT_HEADER = 'age-encryption.org/v1\n-> scrypt ';

/** Catches accidents: whether a recovery key opens it, only the browser can tell. */
function looksLikeRecoveryWrap(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength > MAX_RECOVERY_WRAP_BYTES) return false;
  return new TextDecoder().decode(bytes.slice(0, SCRYPT_HEADER.length)) === SCRYPT_HEADER;
}

/** Which recovery wrap is in place, by its SHA-256. */
async function recoveryInPlace(bucket: R2Bucket): Promise<string | undefined> {
  const object = await bucket.get(RECOVERY_KEY);
  return object ? sha256Hex(await object.arrayBuffer()) : undefined;
}

/** Keeps a wrap under `retired/`, in a file of this swap's own even when two run at once. */
async function retire(bucket: R2Bucket, bytes: ArrayBuffer, sha256: string): Promise<string> {
  for (let time = Date.now(); ; time++) {
    const key = retiredKey(new Date(time), sha256);
    // oxlint-disable-next-line no-await-in-loop -- once, unless the name is taken
    if (await bucket.put(key, bytes, { onlyIf: new Headers({ 'if-none-match': '*' }) })) return key;
  }
}

/** Whether another copy of the wrap kept as `key` is there too. */
async function hasOtherCopy(bucket: R2Bucket, key: string): Promise<boolean> {
  const ending = key.slice(-RETIRED_ENDING_CHARS);
  const { objects } = await bucket.list({ prefix: RETIRED_PREFIX, limit: LIST_PAGE });
  return objects.some((object) => object.key !== key && object.key.endsWith(ending));
}

/**
 * The one place a recovery wrap is overwritten. Keeps the old one under `retired/` first, and
 * swaps nothing when that fails. Looks for the waiting wrap once more right before the write,
 * so an undo during the swap still counts. Says why when it wrote nothing.
 */
async function swapRecovery(
  bucket: R2Bucket,
  current: { bytes: ArrayBuffer; sha256: string; etag: string },
  from: string,
  next: ArrayBuffer,
): Promise<'swapped' | 'not-found' | 'changed'> {
  const kept = await retire(bucket, current.bytes, current.sha256);
  const isWaiting = (await bucket.head(from)) !== null;
  const written =
    isWaiting && (await bucket.put(RECOVERY_KEY, next, { onlyIf: { etagMatches: current.etag } }));
  if (written) return 'swapped';
  try {
    // Nothing waiting: the old wrap is still in place, or the swap that replaced it kept its own.
    if (!isWaiting || (await hasOtherCopy(bucket, kept))) await bucket.delete(kept);
  } catch {
    // One copy too many, which goes with the others after `RETIRED_DAYS`.
  }
  return isWaiting ? 'changed' : 'not-found';
}

/**
 * Puts a waiting recovery wrap in place of `keys/recovery.age`, so the old recovery key stops
 * working. One conditional R2 write: there is always a whole wrap in place, and of two
 * devices swapping at once only one wins. The same request sent twice, one after the other or
 * at once, succeeds both times: before it refuses, it reads what is in place again.
 */
app.put(RECOVERY_PATH, async (c) => {
  if (c.var.caller.kind !== 'person') return c.json(fail('person-only'), 403);
  const swap: unknown = await c.req.json().catch(() => undefined);
  if (!isRecoverySwap(swap)) return c.json(fail('bad-key'), 400);
  const { VAULT } = c.env;
  const done = async () => {
    // In place already, so a copy left behind is no failure: it opens with the same key.
    await VAULT.delete(swap.from).catch(() => undefined);
    return c.body(null, 204);
  };
  const refuse = async (error: 'not-found' | 'changed') =>
    (await recoveryInPlace(VAULT)) === swap.sha256
      ? done()
      : c.json(fail(error), error === 'not-found' ? 404 : 409);

  const object = await VAULT.get(RECOVERY_KEY);
  if (!object) return c.json(fail('changed'), 409);
  const bytes = await object.arrayBuffer();
  const current = { bytes, sha256: await sha256Hex(bytes), etag: object.etag };
  if (current.sha256 === swap.sha256) return done();
  if (current.sha256 !== swap.replaces) return c.json(fail('changed'), 409);
  const waiting = await VAULT.get(swap.from);
  if (!waiting) return refuse('not-found');
  const next = await waiting.arrayBuffer();
  if ((await sha256Hex(next)) !== swap.sha256) return c.json(fail('changed'), 409);
  if (!looksLikeRecoveryWrap(next)) return c.json(fail('bad-wrap'), 400);
  const result = await swapRecovery(VAULT, current, swap.from, next);
  return result === 'swapped' ? done() : refuse(result);
});

/** This build's commit (`vite.config.ts`), or `unknown` when it wasn't built by Vite. */
const BUILD =
  typeof KEYS_BUILD_COMMIT === 'string' && KEYS_BUILD_COMMIT ? KEYS_BUILD_COMMIT : UNKNOWN_BUILD;

/**
 * The build and the newest vault format this deployment's app writes. The CLI
 * checks it before saving (`cli/app-version.ts`). Behind Access like everything else.
 */
app.get(VERSION_PATH, (c) =>
  c.json({ build: BUILD, vaultFormat: VAULT_FORMAT } satisfies AppVersion, 200, {
    'cache-control': 'no-store',
  }),
);

/**
 * A website's icon (`site-icon.ts`), cached by Cloudflare under a made-up URL. The
 * host is never logged: invocation logs and traces are off (`cloudflare.config.ts`).
 */
app.get(ICON_PATH, async (c) => {
  const host = (c.req.query('domain') ?? '').toLowerCase();
  const own = new URL(c.req.url).hostname;
  if (!publicHost(host, own)) return c.json(fail('bad-key'), 400);
  // The Workers cache; a plain Node run (tests) has none.
  const cache = typeof caches === 'undefined' ? undefined : caches.default;
  const key = `https://${own}/__icons/${host}`;
  const cached = await cache?.match(key);
  if (cached) return forBrowser(cached);
  const response = iconResponse(await findIcon(host, (url, init) => fetch(url, init), own));
  c.executionCtx.waitUntil(cache?.put(key, response.clone()) ?? Promise.resolve());
  return forBrowser(response);
});

app.all('/api/*', (c) => c.json(fail('not-found'), 404));

/**
 * The page's own rules: only this origin's scripts, no framing, no outside
 * connections. A secrets app trusts whoever serves its JavaScript, so nothing else
 * may run or be loaded. Inline styles stay allowed for animation and layout
 * values set from script.
 */
const IS_VITE_DEV = (import.meta as { env?: { DEV?: boolean } }).env?.DEV === true;

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': [
    "default-src 'self'",
    // Vite's dev server injects an inline React Refresh preamble; the built app has none.
    // `import.meta.env` exists only when Vite builds the Worker, so a bundle built any other way gets the strict rule.
    IS_VITE_DEV ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self'",
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; '),
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'cross-origin-opener-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** A year: the longest `max-age` browsers honour, for files named by their content hash. */
const IMMUTABLE_MAX_AGE = 365 * 24 * 60 * 60;
/** A day. */
const LOGO_MAX_AGE = 24 * 60 * 60;

/**
 * How long a browser may keep each kind of file. Cloudflare's asset handling sends
 * `public, max-age=0, must-revalidate` for everything; that is right for most files
 * but too strict for hashed builds and leaves `sw.js` to browser defaults.
 * - `sw.js` (which removes the service worker of earlier builds) is never stored.
 * - Pages revalidate on every load, so a reload always gets the current `index.html`.
 * - Hashed build files (`/assets/`) never change under a name.
 * - Provider logos (`/logos/`) change rarely, so a day is kept without asking.
 * `private` because every file sits behind Cloudflare Access.
 */
export function cacheControlFor(pathname: string, contentType: string | null) {
  if (pathname === '/sw.js') return 'no-store';
  if (contentType?.startsWith('text/html')) return 'private, no-cache';
  if (pathname.startsWith('/assets/')) {
    return `private, max-age=${IMMUTABLE_MAX_AGE}, immutable`;
  }
  if (pathname.startsWith('/logos/') && contentType?.startsWith('image/')) {
    return `private, max-age=${LOGO_MAX_AGE}`;
  }
  return null;
}

app.all('*', async (c) => {
  const response = await c.env.ASSETS.fetch(c.req.raw);
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) headers.set(name, value);
  const cacheControl =
    response.ok || response.status === 304
      ? cacheControlFor(new URL(c.req.url).pathname, headers.get('content-type'))
      : null;
  if (cacheControl) headers.set('cache-control', cacheControl);
  return new Response(response.body, { status: response.status, headers });
});
