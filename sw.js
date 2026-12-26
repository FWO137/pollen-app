// Minimal app-shell service worker.
//
// Two jobs only:
//  1. Satisfy Chrome/Android's installability criteria (a registered SW
//     with a fetch handler) so "Zum Startbildschirm hinzufügen" is offered
//     there the way it already works out of the box on iOS Safari.
//  2. Let the static shell (markup, styles, pollen-logic.js, icons) still
//     load when fully offline, instead of the browser's native offline
//     error page.
//
// Pollen data itself is deliberately NOT cached here — that's already
// handled by the app's own localStorage cache + fetch-timeout logic in
// app/, which understands data freshness. This worker only ever
// touches same-origin shell assets and leaves every API call (DWD/LGL
// redirects, Open-Meteo) to pass straight through untouched.

const CACHE_NAME = 'pollen-shell-v7';
const SHELL_PATHS = [
  '/',
  '/index.html',
  '/pollen-logic.js',
  '/app/api.mjs',
  '/app/bootstrap.js',
  '/app/forecast.mjs',
  '/app/history.mjs',
  '/app/location.mjs',
  '/app/logic.mjs',
  '/app/main.mjs',
  '/app/push.mjs',
  '/app/settings.mjs',
  '/app/state.mjs',
  '/app/storage.mjs',
  '/app/styles.css',
  '/assets/fonts/PlusJakartaSans-Variable.woff2',
  '/assets/botanical/hero-spring.webp',
  '/assets/botanical/hero-spring-dark.webp',
  '/assets/botanical/hero-winter.webp',
  '/assets/botanical/hero-winter-dark.webp',
  '/assets/botanical/rain-leaf.webp',
  '/assets/botanical/rain-leaf-dark.webp',
  '/assets/botanical/icon-birke.webp',
  '/assets/botanical/icon-graeser.webp',
  '/assets/botanical/icon-hasel.webp',
  '/assets/botanical/icon-erle.webp',
  '/assets/botanical/icon-beifuss.webp',
  '/assets/botanical/icon-ambrosia.webp',
  '/app/ui/forecast.mjs',
  '/app/ui/status.mjs',
  '/app/ui/health.mjs',
  '/app/ui/symptoms.mjs',
  '/app/ui/trend.mjs',
  '/manifest.webmanifest',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-512-maskable.png',
  '/icons/favicon-32.png',
  '/icons/favicon-16.png',
  '/icons/og-image.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_PATHS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n.startsWith('pollen-shell-') && n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return; // cross-origin (Open-Meteo etc.) — passthrough
  if (!SHELL_PATHS.includes(url.pathname)) return;  // /dwd-api, /lgl-api etc. — passthrough

  // Network-first so a deploy is picked up immediately while online;
  // fall back to the cached shell only when the network is unreachable.
  event.respondWith(
    fetch(request)
      .then(async (response) => {
        if (!response.ok) return (await caches.match(request, { cacheName: CACHE_NAME })) || response;
        const copy = response.clone();
        // Cache only successful same-origin shell responses.
        await caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
        return response;
      })
      .catch(() => caches.match(request, { cacheName: CACHE_NAME }))
  );
});

// ─── Push notifications ─────────────────────────────────────────────────────
// The server (netlify/functions/check-pollen.mjs, run on a schedule, plus
// subscribe.mjs's immediate confirmation push) sends a JSON payload of
// {title, body}; this just has to display it. iOS Safari push notifications
// only work for a web app installed via "Zum Home-Bildschirm hinzufügen"
// (iOS 16.4+) — that's an Apple-side requirement, nothing to detect here.
self.addEventListener('push', (event) => {
  let data = { title: 'Pollenflug', body: 'Neue Pollenwerte verfügbar.' };
  try {
    if (event.data) data = { ...data, ...event.data.json() };
  } catch {
    // Non-JSON payload (shouldn't happen from our own server) — fall back to the default text above.
  }

  event.waitUntil(
    self.registration.showNotification(data.title, {
      body: data.body,
      icon: '/icons/icon-192.png',
      badge: '/icons/favicon-32.png',
      tag: 'pollen-update', // a newer update replaces an unread older one instead of stacking
      data: { url: '/' },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = event.notification.data?.url || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      const existing = clients.find((c) => new URL(c.url).pathname === new URL(targetUrl, self.location.origin).pathname);
      if (existing) return existing.focus();
      return self.clients.openWindow(targetUrl);
    })
  );
});
