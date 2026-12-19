// Service Worker: App-Shell offline aus dem Cache, Updates erst nach Bestätigung.
// Bei jeder Änderung an Dateien der App-Shell VERSION erhöhen.
const VERSION = 'v2.2.0';
const CACHE = `training-${VERSION}`;

// Alle Pfade relativ zum Scope (die App läuft unter /trainings-app/)
const SHELL = [
  './',
  './index.html',
  './manifest.json',
  './css/app.css',
  './js/app.js',
  './js/ui.js',
  './js/ble.js',
  './js/session.js',
  './js/adaptive.js',
  './js/store.js',
  './js/plan.js',
  './js/charts.js',
  './js/feedback.js',
  './js/dashboard.js',
  './js/sheetsync.js',
  './js/util.js',
  './fonts/sora-latin.woff2',
  './fonts/plexmono-400.woff2',
  './fonts/plexmono-600.woff2',
  './fonts/plexmono-700.woff2',
  './assets/nosleep.mp4',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-192.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', event => {
  // cache: 'reload' umgeht den HTTP-Cache von GitHub Pages (max-age=600)
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
  // Kein skipWaiting hier: Ein Update soll kein laufendes Training unterbrechen.
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter(k => k.startsWith('training-') && k !== CACHE).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

// Die Seite schickt 'skipWaiting', wenn der Nutzer „Jetzt aktualisieren“ tippt.
self.addEventListener('message', event => {
  if (event.data === 'skipWaiting') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  // Fremde Domains (z. B. Google-Sheet-CSV) nie cachen: immer frisch aus dem Netz.
  if (url.origin !== self.location.origin) return;

  // Navigation: App-Shell, auch offline
  if (req.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then(hit => hit || fetch(req)),
    );
    return;
  }

  // Cache first, sonst Netz (und gleich für später ablegen)
  event.respondWith((async () => {
    const hit = await caches.match(req, { ignoreSearch: true });
    if (hit) return hit;
    const res = await fetch(req);
    if (res.ok && res.type === 'basic') {
      const c = await caches.open(CACHE);
      c.put(req, res.clone());
    }
    return res;
  })());
});
