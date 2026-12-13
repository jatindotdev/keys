/**
 * The icon of a website, for a credential with no bundled logo. The Worker asks the
 * site itself (no icon service) and keeps nothing but Cloudflare's cache of the answer.
 *
 * The host comes from the person's vault but is treated as hostile: only public host
 * names over https on the default port, every redirect checked again, no cookies or
 * other headers forwarded, size and time caps, and only real images come back.
 */

/** How many redirects one request follows. */
const MAX_REDIRECTS = 5;
/** How many candidate icons are tried. */
const MAX_TRIES = 5;
const MAX_PAGE_BYTES = 512 * 1024;
const MAX_MANIFEST_BYTES = 256 * 1024;
export const MAX_ICON_BYTES = 512 * 1024;
const REQUEST_TIMEOUT_MS = 5000;
const TOTAL_TIMEOUT_MS = 10_000;

/** Names that never belong to a public website. */
const PRIVATE_SUFFIXES = new Set([
  'arpa',
  'corp',
  'example',
  'home',
  'internal',
  'intranet',
  'invalid',
  'lan',
  'local',
  'localdomain',
  'localhost',
  'onion',
  'private',
  'test',
]);

const HOST =
  /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;

/** Whether `host` is a public host name (never an IP address) other than `own`. */
export function publicHost(host: string, own?: string): boolean {
  if (!HOST.test(host) || host === own) return false;
  return !PRIVATE_SUFFIXES.has(host.slice(host.lastIndexOf('.') + 1));
}

export type Fetcher = (url: string, init: RequestInit) => Promise<Response>;

export interface Icon {
  bytes: Uint8Array;
  type: string;
}

interface Context {
  fetcher: Fetcher;
  own?: string;
  signal: AbortSignal;
}

/** The body up to `max` bytes; `whole` is false when there was more. */
async function read(response: Response, max: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  let whole = true;
  const body: ReadableStream<Uint8Array> | null = response.body;
  // Leaving the loop early cancels the stream.
  for await (const value of body ?? []) {
    const room = max - size;
    chunks.push(value.length > room ? value.subarray(0, room) : value);
    size += Math.min(value.length, room);
    if (value.length > room) {
      whole = false;
      break;
    }
  }
  const bytes = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.length;
  }
  return { bytes, whole };
}

/** A GET that only ever reaches public https hosts, redirects included. */
async function get(start: string, max: number, context: Context) {
  let url = start;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const target = new URL(url);
    if (target.protocol !== 'https:' || target.port || target.username || target.password)
      return undefined;
    if (!publicHost(target.hostname, context.own)) return undefined;
    // oxlint-disable-next-line no-await-in-loop -- a redirect needs the answer before it
    const response = await context.fetcher(target.href, {
      redirect: 'manual',
      signal: AbortSignal.any([context.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
      headers: {
        accept: 'text/html,application/manifest+json,image/*;q=0.9,*/*;q=0.5',
        'user-agent': 'Mozilla/5.0 (compatible; icon fetcher)',
      },
    });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      url = new URL(location, target).href;
      continue;
    }
    if (!response.ok) return undefined;
    // oxlint-disable-next-line no-await-in-loop -- the loop ends here
    return { ...(await read(response, max)), url: target.href };
  }
  return undefined;
}

const attempt = (start: string, max: number, context: Context) =>
  get(start, max, context).catch(() => undefined);

const ascii = (bytes: Uint8Array, from: number, to: number) =>
  String.fromCharCode(...bytes.subarray(from, to));

/** The image type the bytes themselves say, or undefined for anything else. */
export function imageType(bytes: Uint8Array): string | undefined {
  if (ascii(bytes, 1, 4) === 'PNG' && bytes[0] === 0x89) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (ascii(bytes, 0, 4) === 'GIF8') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon';
  const head = new TextDecoder().decode(bytes.subarray(0, 1024)).trimStart();
  if (head.startsWith('<') && /<svg[\s>]/i.test(head) && !/<html[\s>]/i.test(head))
    return 'image/svg+xml';
  return undefined;
}

interface Candidate {
  url: string;
  /** Higher is better: the icon's pixel width, or `VECTOR`. */
  score: number;
}

const VECTOR = 10_000;
/** Past this, a larger raster adds nothing at the sizes drawn. */
const ENOUGH = 512;
const APPLE_SIZE = 180;
const UNSIZED = 32;
const FAVICON = 16;

function attributes(tag: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, name, double, single, bare] of tag.matchAll(
    /([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g,
  )) {
    out.set((name ?? '').toLowerCase(), (double ?? single ?? bare ?? '').replaceAll('&amp;', '&'));
  }
  return out;
}

const largest = (sizes: string | undefined) =>
  Math.max(0, ...[...(sizes ?? '').matchAll(/(\d+)x\d+/gi)].map((m) => Number(m[1])));

function score(href: string, type: string | undefined, sizes: string | undefined, other: number) {
  if (type === 'image/svg+xml' || /\.svg(?:$|\?)/i.test(href) || sizes === 'any') return VECTOR;
  return Math.min(largest(sizes) || other, ENOUGH);
}

function absolute(href: string, base: string): string | undefined {
  try {
    return new URL(href, base).href;
  } catch {
    return undefined;
  }
}

/** The icons and the manifest a page names. */
export function pageIcons(html: string, base: string) {
  const icons: Candidate[] = [];
  let manifest: string | undefined;
  for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
    const link = attributes(tag);
    const rel = (link.get('rel') ?? '').toLowerCase().split(/\s+/);
    const href = link.get('href');
    const url = href ? absolute(href, base) : undefined;
    if (!href || !url) continue;
    if (rel.includes('manifest')) manifest = url;
    const apple = rel.some((r) => r.startsWith('apple-touch-icon'));
    if (!apple && !rel.includes('icon')) continue;
    const other = apple ? APPLE_SIZE : UNSIZED;
    icons.push({ url, score: score(href, link.get('type'), link.get('sizes'), other) });
  }
  return { icons, manifest };
}

function isEntry(value: unknown): value is { src: string } & Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && 'src' in value && typeof value.src === 'string'
  );
}

/** A web manifest's icons, without the maskable-only ones, which carry a wide margin. */
export function manifestIcons(text: string, base: string): Candidate[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  const list =
    typeof parsed === 'object' &&
    parsed !== null &&
    'icons' in parsed &&
    Array.isArray(parsed.icons)
      ? (parsed.icons as unknown[])
      : [];
  return list.filter(isEntry).flatMap((icon) => {
    const purpose = typeof icon.purpose === 'string' ? icon.purpose : 'any';
    const url = absolute(icon.src, base);
    if (!url || !purpose.split(/\s+/).includes('any')) return [];
    const type = typeof icon.type === 'string' ? icon.type : undefined;
    const sizes = typeof icon.sizes === 'string' ? icon.sizes : undefined;
    return [{ url, score: score(icon.src, type, sizes, UNSIZED) }];
  });
}

/** The best icon `host` offers: vector, else the largest raster, else its favicon. */
export async function findIcon(
  host: string,
  fetcher: Fetcher,
  own?: string,
): Promise<Icon | undefined> {
  if (!publicHost(host, own)) return undefined;
  const context: Context = { fetcher, own, signal: AbortSignal.timeout(TOTAL_TIMEOUT_MS) };
  const page = await attempt(`https://${host}/`, MAX_PAGE_BYTES, context);
  const base = page?.url ?? `https://${host}/`;
  const found = page
    ? pageIcons(new TextDecoder().decode(page.bytes), base)
    : { icons: [], manifest: undefined };
  const candidates = [...found.icons];
  if (found.manifest) {
    const manifest = await attempt(found.manifest, MAX_MANIFEST_BYTES, context);
    if (manifest?.whole)
      candidates.push(...manifestIcons(new TextDecoder().decode(manifest.bytes), manifest.url));
  }
  candidates.push(
    { url: new URL('/apple-touch-icon.png', base).href, score: APPLE_SIZE - 1 },
    { url: new URL('/favicon.ico', base).href, score: FAVICON },
  );
  const best = [...new Set(candidates.toSorted((a, b) => b.score - a.score).map((c) => c.url))];
  for (const url of best.slice(0, MAX_TRIES)) {
    // oxlint-disable-next-line no-await-in-loop -- the next is tried only if this one fails
    const icon = await attempt(url, MAX_ICON_BYTES, context);
    const type = icon?.whole ? imageType(icon.bytes) : undefined;
    if (icon && type) return { bytes: icon.bytes, type };
  }
  // The favicon is the last resort even when better ones used up the tries.
  const favicon = await attempt(new URL('/favicon.ico', base).href, MAX_ICON_BYTES, context);
  const type = favicon?.whole ? imageType(favicon.bytes) : undefined;
  return favicon && type ? { bytes: favicon.bytes, type } : undefined;
}

/** How long an icon is kept, and how long a site with none is left alone. */
const FOUND_MAX_AGE = 7 * 24 * 60 * 60;
const MISSING_MAX_AGE = 24 * 60 * 60;

/** The answer for one host, as cached: an image nothing can run in, or a 404. */
export function iconResponse(icon: Icon | undefined): Response {
  const headers: Record<string, string> = {
    'cache-control': `public, max-age=${icon ? FOUND_MAX_AGE : MISSING_MAX_AGE}`,
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    'x-content-type-options': 'nosniff',
    'cross-origin-resource-policy': 'same-origin',
    'referrer-policy': 'no-referrer',
  };
  if (!icon) return new Response(null, { status: 404, headers });
  headers['content-type'] = icon.type;
  return new Response(new Uint8Array(icon.bytes), { headers });
}

/** A browser may keep the answer; nothing between it and the person may. */
export function forBrowser(response: Response): Response {
  const headers = new Headers(response.headers);
  headers.set('cache-control', (headers.get('cache-control') ?? '').replace('public', 'private'));
  return new Response(response.body, { status: response.status, headers });
}
