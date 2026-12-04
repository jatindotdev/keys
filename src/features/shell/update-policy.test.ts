// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';

import { pageEntrySrc, runsPrecachedShell, type ShellCaches, updateAction } from './update-policy';

const PRECACHE = 'workbox-precache-v2-https://keys.jatinkumar.dev/';

/** CacheStorage holding the given caches, each a map of URL to body. */
function fakeCaches(caches: Record<string, Record<string, string>>): ShellCaches {
  return {
    keys: async () => Object.keys(caches),
    open: async (name: string) => {
      const entries = caches[name] ?? {};
      return {
        keys: async () => Object.keys(entries).map((url) => new Request(url)),
        match: async (request: RequestInfo | URL) => {
          const url = request instanceof Request ? request.url : String(request);
          return url in entries ? new Response(entries[url]) : undefined;
        },
      } as unknown as Cache;
    },
  };
}

const shell = (entry: string) =>
  `<script src="/theme-boot.js"></script><script type="module" crossorigin src="${entry}"></script>`;

describe('updateAction', () => {
  it('applies at once unless the vault is open', () => {
    expect(updateAction(false)).toBe('apply');
    expect(updateAction(true)).toBe('offer');
  });
});

describe('runsPrecachedShell', () => {
  const caches = fakeCaches({
    'keys-other': { 'https://keys.jatinkumar.dev/index.html': shell('/assets/index-OLD.js') },
    [PRECACHE]: {
      'https://keys.jatinkumar.dev/assets/index-NEW.js': '',
      'https://keys.jatinkumar.dev/index.html?__WB_REVISION__=abc': shell('/assets/index-NEW.js'),
    },
  });

  it('is true when the page loaded the precached entry', async () => {
    expect(await runsPrecachedShell('/assets/index-NEW.js', caches)).toBe(true);
  });

  it('is false for a page from an older build', async () => {
    expect(await runsPrecachedShell('/assets/index-OLD.js', caches)).toBe(false);
  });

  it('is false when unsure', async () => {
    expect(await runsPrecachedShell(null, caches)).toBe(false);
    expect(await runsPrecachedShell('/assets/index-NEW.js', fakeCaches({}))).toBe(false);
    expect(await runsPrecachedShell('/assets/index-NEW.js', fakeCaches({ [PRECACHE]: {} }))).toBe(
      false,
    );
  });
});

describe('pageEntrySrc', () => {
  it('reads the module entry, not the theme boot script', () => {
    const doc = new DOMParser().parseFromString(shell('/assets/index-NEW.js'), 'text/html');
    expect(pageEntrySrc(doc)).toBe('/assets/index-NEW.js');
  });
});
