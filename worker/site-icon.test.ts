import { describe, expect, it } from 'vitest';

import { app } from './app';
import {
  type Fetcher,
  findIcon,
  iconResponse,
  imageType,
  manifestIcons,
  MAX_ICON_BYTES,
  pageIcons,
  publicHost,
} from './site-icon';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const ICO = new Uint8Array([0, 0, 1, 0, 1]);

/** A fake web: each URL's answer, and the ones asked for. */
function web(pages: Record<string, () => Response>) {
  const asked: string[] = [];
  const fetcher: Fetcher = async (url, init) => {
    asked.push(url);
    expect(init.redirect).toBe('manual');
    expect(new Headers(init.headers).has('cookie')).toBe(false);
    expect(new Headers(init.headers).has('authorization')).toBe(false);
    return pages[url]?.() ?? new Response(null, { status: 404 });
  };
  return { fetcher, asked };
}

const redirect = (to: string) => () =>
  new Response(null, { status: 302, headers: { location: to } });
const bytes = (body: Uint8Array) => () => new Response(new Uint8Array(body));
const html = (body: string) => () => new Response(body);

describe('publicHost', () => {
  it('takes public names only', () => {
    expect(publicHost('example.com')).toBe(true);
    expect(publicHost('a.b.co.in')).toBe(true);
    for (const host of [
      'localhost',
      '127.0.0.1',
      '10.0.0.8',
      '169.254.169.254',
      '[::1]',
      '2130706433',
      '0x7f.0.0.1',
      'router.local',
      'db.internal',
      'intranet',
      'nas.home.arpa',
      'a.example.com:8080',
      'user@example.com',
      'example.com/path',
    ])
      expect(publicHost(host), host).toBe(false);
    expect(publicHost('keys.example.com', 'keys.example.com')).toBe(false);
  });
});

describe('findIcon', () => {
  it('refuses a private host without asking anything', async () => {
    const { fetcher, asked } = web({});
    expect(await findIcon('192.168.1.1', fetcher)).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('never follows a redirect or a link off public https', async () => {
    const { fetcher, asked } = web({
      'https://site.com/': html(
        '<link rel="icon" href="http://site.com/a.png" sizes="512x512">' +
          '<link rel="icon" href="https://127.0.0.1/b.png" sizes="256x256">' +
          '<link rel="icon" href="https://site.com:8443/c.png" sizes="200x200">' +
          '<link rel="icon" href="/d.png" sizes="64x64">',
      ),
      'https://site.com/d.png': redirect('https://metadata.internal/latest'),
      'https://site.com/apple-touch-icon.png': redirect('http://site.com/plain.png'),
      'https://site.com/favicon.ico': bytes(ICO),
    });
    expect((await findIcon('site.com', fetcher))?.type).toBe('image/x-icon');
    for (const url of asked) {
      const { protocol, hostname, port } = new URL(url);
      expect([protocol, hostname, port], url).toEqual(['https:', 'site.com', '']);
    }
  });

  it('prefers a vector, then the largest, and checks the bytes', async () => {
    const { fetcher } = web({
      'https://site.com/': redirect('https://www.site.com/'),
      'https://www.site.com/': html(
        '<link rel="apple-touch-icon" href="/apple.png">' +
          '<link rel="icon" type="image/svg+xml" href="/i.svg">',
      ),
      'https://www.site.com/i.svg': html('<html>not an image</html>'),
      'https://www.site.com/apple.png': bytes(PNG),
    });
    expect(await findIcon('site.com', fetcher)).toEqual({ bytes: PNG, type: 'image/png' });
  });

  it('drops an icon over the size cap', async () => {
    const big = new Uint8Array(MAX_ICON_BYTES + 1);
    big.set(PNG);
    const { fetcher } = web({ 'https://site.com/favicon.ico': bytes(big) });
    expect(await findIcon('site.com', fetcher)).toBeUndefined();
  });

  it('gives up after too many redirects', async () => {
    const { fetcher, asked } = web({ 'https://loop.com/': redirect('https://loop.com/') });
    expect(await findIcon('loop.com', fetcher)).toBeUndefined();
    expect(asked.filter((u) => u === 'https://loop.com/')).toHaveLength(6);
  });
});

describe('reading a site', () => {
  it('ranks link and manifest icons', () => {
    const found = pageIcons(
      `<link rel="manifest" href="/m.json"><link rel='shortcut icon' href=/f.ico>` +
        '<link rel="mask-icon" href="/mask.svg">',
      'https://site.com/',
    );
    expect(found.manifest).toBe('https://site.com/m.json');
    expect(found.icons).toEqual([{ url: 'https://site.com/f.ico', score: 32 }]);
    const icons = manifestIcons(
      JSON.stringify({
        icons: [
          { src: 'a.png', sizes: '192x192' },
          { src: 'm.png', sizes: '512x512', purpose: 'maskable' },
        ],
      }),
      'https://site.com/m.json',
    );
    expect(icons).toEqual([{ url: 'https://site.com/a.png', score: 192 }]);
  });

  it('knows images by their bytes', () => {
    expect(imageType(new TextEncoder().encode('<?xml version="1.0"?><svg xmlns="x"/>'))).toBe(
      'image/svg+xml',
    );
    expect(imageType(new TextEncoder().encode('<!doctype html><svg></svg>'))).toBe('image/svg+xml');
    expect(imageType(new TextEncoder().encode('<html><svg></svg></html>'))).toBeUndefined();
    expect(imageType(new TextEncoder().encode('alert(1)'))).toBeUndefined();
  });
});

describe('the answer', () => {
  it('can run nothing, and keeps a miss for less time', () => {
    const found = iconResponse({ bytes: PNG, type: 'image/png' });
    expect(found.headers.get('content-security-policy')).toContain('sandbox');
    expect(found.headers.get('x-content-type-options')).toBe('nosniff');
    expect(found.headers.get('cache-control')).toBe('public, max-age=604800');
    const missing = iconResponse(undefined);
    expect([missing.status, missing.headers.get('cache-control')]).toEqual([
      404,
      'public, max-age=86400',
    ]);
  });

  it('needs a caller Access let in', async () => {
    const response = await app.request('https://keys.example.com/api/icon?domain=site.com', {}, {});
    expect(response.status).toBe(401);
  });
});
