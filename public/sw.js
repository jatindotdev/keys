// oxlint-disable typescript/no-unsafe-call, typescript/no-unsafe-member-access -- service worker globals aren't typed here
// Keys has no service worker. This one replaces the worker earlier builds installed: it takes
// over at once, deletes that worker's caches and unregisters itself. Keep the file: browsers
// that still have the old worker fetch this path to check for a new one.
self.addEventListener('install', () => {
  self.skipWaiting();
});
self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.map((name) => caches.delete(name)));
      await self.registration.unregister();
    })(),
  );
});
