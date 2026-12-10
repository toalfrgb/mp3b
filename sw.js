// Service worker: cache the app shell, runtime-cache audio for offline reuse.
const SHELL = [
  './',
  './index.html',
  './app.js',
  './manifest.json',
  './album.jpg',
  './icon-192.png',
  './icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open('shell-v1').then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== 'shell-v1' && k !== 'media-v1').map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;

  // Audio: network first, fall back to cache (tolerates storage quota errors on iOS)
  if (/\/tracks\//.test(url.pathname)) {
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          const copy = res.clone();
          caches.open('media-v1').then((c) => c.put(e.request, copy).catch(() => {})).catch(() => {});
          return res;
        })
        .catch(() => caches.match(e.request))
    );
    return;
  }

  // App shell: cache first
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request))
  );
});