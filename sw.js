const CACHE_NAME = 'joy-stock-manager-v4.1';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './js/crypto.js',
  './js/db.js',
  './js/i18n.js',
  './js/auth.js',
  './js/backup.js',
  './js/sync.js',
  './js/crm.js',
  './js/accounting.js',
  './js/billing.js',
  './js/inventory.js',
  './js/scanner.js',
  './js/analytics.js',
  './js/diagnostics.js',
  './manifest.webmanifest',
  './logo.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(cached =>
      cached || fetch(event.request).then(resp => {
        if (resp.ok && event.request.url.startsWith(self.location.origin)) {
          const copy = resp.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy));
        }
        return resp;
      }).catch(() => cached)
    )
  );
});
