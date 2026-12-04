/**
 * What the updater does with a new version: apply it at once while nothing can be
 * lost (the vault is locked, still loading, or not set up), or offer a reload while
 * the vault is open, since a reload drops the in-memory key and locks it.
 */
export function updateAction(unlocked: boolean): 'apply' | 'offer' {
  return unlocked ? 'offer' : 'apply';
}

/** The part of `CacheStorage` the check reads, so tests can pass a fake. */
export type ShellCaches = Pick<CacheStorage, 'keys' | 'open'>;

/** Workbox names its precache `workbox-precache-v2-<scope>`. */
const PRECACHE_PREFIX = 'workbox-precache';

/**
 * Whether the page already runs the shell the active service worker has precached:
 * its `index.html` loads the same entry script as this page. Pages load from the
 * network first, so a normal reload usually brings the new version before its
 * service worker takes over; reloading again then would only flash the lock screen.
 * Any doubt (no precache, no shell, no entry) answers false, so the caller reloads.
 *
 * Call it once the new worker is `activated`: activation drops the old version's
 * entries from the precache.
 */
export async function runsPrecachedShell(entrySrc: string | null, caches: ShellCaches) {
  if (!entrySrc) return false;
  for (const name of await caches.keys()) {
    if (!name.startsWith(PRECACHE_PREFIX)) continue;
    // oxlint-disable-next-line no-await-in-loop -- there is one precache; the loop stops at it
    const cache = await caches.open(name);
    // oxlint-disable-next-line no-await-in-loop -- same
    const requests = await cache.keys();
    const shell = requests.find((r) => new URL(r.url).pathname === '/index.html');
    if (!shell) continue;
    // oxlint-disable-next-line no-await-in-loop -- same
    const html = await (await cache.match(shell))?.text();
    return html?.includes(`src="${entrySrc}"`) ?? false;
  }
  return false;
}

/** The entry script this page was loaded with, as written in its `index.html`. */
export function pageEntrySrc(doc: Document): string | null {
  return doc.querySelector('script[type="module"][src]')?.getAttribute('src') ?? null;
}
