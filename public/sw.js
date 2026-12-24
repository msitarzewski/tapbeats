// @ts-nocheck
/* eslint-disable no-undef, no-restricted-globals */

const CACHE_VERSION = 'tapbeats-__BUILD_ID__';
const PRECACHE_URLS = self.__PRECACHE_MANIFEST__ || [];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_VERSION)
      // Past the browser's own cache: a stale index.html would ask for files that are gone
      .then((cache) =>
        cache.addAll(PRECACHE_URLS.map((url) => new Request(url, { cache: 'reload' }))),
      )
      // Pages of the first release cannot tell a waiting version to take over, so it must not wait
      .then(() => caches.has('tapbeats-v1'))
      .then((isFirstRelease) => (isFirstRelease ? self.skipWaiting() : undefined)),
  );
  // Otherwise the new version waits until the person accepts the update
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))),
      ),
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  // Navigation requests: serve cached index.html
  if (event.request.mode === 'navigate') {
    event.respondWith(caches.match('/index.html').then((cached) => cached || fetch(event.request)));
    return;
  }

  // Cache-first for precached assets
  event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
});

// Listen for skip waiting message from app
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});
