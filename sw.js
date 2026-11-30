/**
 * Service worker: offline app shell.
 *
 * Strategy during development: network first, cache as fallback. Changes are visible
 * on the next reload without bumping a version; offline the last fetched copy is used.
 * Bump CACHE_NAME when the file list changes.
 */
const CACHE_NAME = 'bike-shell-v10';

// "./" instead of "./index.html": `npx serve` redirects /index.html → /, and a
// redirected response must not be served for a navigation request.
const APP_SHELL = [
  './',
  './diagnose.html',
  './manifest.webmanifest',
  './css/ride.css',
  './css/diagnostics.css',
  './icons/icon.svg',
  './icons/icon-maskable.svg',
  './js/format.js',
  './js/log.js',
  './js/support.js',
  './js/wake-lock.js',
  './js/settings.js',
  './js/hr-control.js',
  './js/ble/uuids.js',
  './js/ble/byte-reader.js',
  './js/ble/gatt-queue.js',
  './js/ble/reconnect.js',
  './js/ble/ble-device.js',
  './js/ble/ftms-parse.js',
  './js/ble/ftms.js',
  './js/ble/heart-rate.js',
  './js/ui/resistance-chart.js',
  './js/ui/ride.js',
  './js/ui/diagnostics.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      const response = await fetch(request);
      if (response.ok && !response.redirected) cache.put(request, response.clone());
      return response;
    } catch (error) {
      const cached = await cache.match(request, { ignoreSearch: true });
      if (cached) return cached;
      if (request.mode === 'navigate') {
        const shell = await cache.match('./');
        if (shell) return shell;
      }
      throw error;
    }
  })());
});
