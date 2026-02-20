/**
 * AMH Hospital — Service Worker v2
 * Cache-first for static assets. Network-first for pages & API.
 * Offline fallback via /offline.html
 */

const CACHE_NAME   = 'amh-cache-v2';
const OFFLINE_PAGE = '/offline.html';

// Pre-cache: only guaranteed-to-exist static assets
const PRE_CACHE = [
  '/index.html',
  '/offline.html',
  '/manifest.json',
  '/assets/css/main.css',
  '/assets/css/components.css',
  '/assets/js/utils.js',
  '/assets/js/supabase.js',
  '/assets/js/auth.js',
  '/assets/js/admin-auth.js',
  '/assets/js/audit.js',
  '/assets/js/qr.js',
  '/assets/js/card.js',
  '/assets/js/booking.js',
  '/assets/images/icon.svg',
  '/assets/images/logo.png',
  '/assets/images/favicon.ico',
  '/config.js',
];

// ── Install ──────────────────────────────────────────────────────────────────
self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => {
      // Add each URL individually so one failure doesn't block everything
      return Promise.allSettled(
        PRE_CACHE.map(url => cache.add(url).catch(() => null))
      );
    })
  );
  self.skipWaiting();
});

// ── Activate: delete old caches ──────────────────────────────────────────────
self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys =>
      Promise.all(
        keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

// ── Fetch ────────────────────────────────────────────────────────────────────
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);

  // Only handle GET
  if (request.method !== 'GET') return;

  // Pass through: Supabase, CDN, Google Fonts, external APIs
  const externalHosts = [
    'supabase.co', 'supabase.in',
    'unpkg.com', 'jsdelivr.net',
    'googleapis.com', 'gstatic.com',
    'cloudflare.com', 'cdnjs.cloudflare.com',
    'fonts.gstatic.com',
  ];
  if (externalHosts.some(h => url.hostname.includes(h))) return;

  // HTML pages → network-first, cache fallback, then offline page
  if (request.destination === 'document') {
    event.respondWith(
      fetch(request)
        .then(res => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then(c => c.put(request, clone));
          return res;
        })
        .catch(async () => {
          const cached = await caches.match(request);
          return cached || caches.match(OFFLINE_PAGE);
        })
    );
    return;
  }

  // Static assets (CSS/JS/images/fonts) → cache-first, network fallback
  event.respondWith(
    caches.match(request).then(cached => {
      if (cached) return cached;
      return fetch(request).then(res => {
        if (res && res.ok) {
          caches.open(CACHE_NAME).then(c => c.put(request, res.clone()));
        }
        return res;
      }).catch(() => null);
    })
  );
});
