import { Hono } from 'hono';

import { ICON_PATH } from '../shared/icons';
import {
  type ApiError,
  isDeletableKey,
  isWritableKey,
  MAX_OBJECT_BYTES,
  type ObjectInfo,
  previousVaultKey,
} from '../shared/objects';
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
 * objects, never overwrites one, and deletes only unlock slots
 * (`shared/objects.ts`), for a signed-in person.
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
 * (the CLI). Both may read and create; only a person may delete.
 */
app.use('*', async (c, next) => {
  const caller = await accessCaller(c.req.raw, c.env);
  if (!caller) return c.json(fail('unauthorized'), 401);
  c.set('caller', caller);
  return next();
});

app.get('/api/objects', async (c) => {
  const prefix = c.req.query('prefix') ?? '';
  const objects: ObjectInfo[] = [];
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page needs the previous page's cursor
    const page = await c.env.VAULT.list({ prefix, cursor, limit: LIST_PAGE });
    for (const o of page.objects) {
      objects.push({ key: o.key, size: o.size, uploaded: o.uploaded.toISOString() });
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return c.json({ objects }, 200, { 'cache-control': 'no-store' });
});

app.get('/api/objects/:key{.+}', async (c) => {
  const object = await c.env.VAULT.get(c.req.param('key'));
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
  const length = Number(c.req.header('content-length') ?? NaN);
  if (!Number.isFinite(length) || length > MAX_OBJECT_BYTES) {
    return c.json(fail('too-large'), 413);
  }
  const body = await c.req.arrayBuffer();
  if (body.byteLength > MAX_OBJECT_BYTES) return c.json(fail('too-large'), 413);
  // A vault version follows the one before it, so nobody can jump to the last
  // possible number and leave no name for the next save. Versions can't be
  // deleted through the API, so the check stays true once it passes.
  const previous = previousVaultKey(key);
  if (previous && !(await c.env.VAULT.head(previous))) return c.json(fail('no-previous'), 409);
  // Create only: R2 refuses the write when an object with this name exists, so two
  // devices racing for the same vault version can't both win.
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
  await c.env.VAULT.delete(key);
  return c.body(null, 204);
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
