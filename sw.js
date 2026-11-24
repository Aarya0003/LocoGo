// Service worker: makes the game installable and lets it start without a connection once it has been played.
// tools/package.js fills in CACHE (a hash of the build, so every new build gets a fresh cache) and SHELL
// (the page, the game code and the 3D engine, cached on install so the game can start offline).
//  - the page itself is always stored as ./index.html, whatever query string it was opened with
//  - textures, skies and the engine are served from the cache first; the game code is fetched fresh when
//    online, with the cached copy as the offline fallback
const CACHE = 'railsim-87c720c637';
const SHELL = ["./","./index.html","./manifest.webmanifest","./assets/icons/icon-192.png","./assets/icons/icon-512.png","./src/audio.js","./src/buildings.js","./src/cab.js","./src/career.js","./src/events.js","./src/gfx.js","./src/main.js","./src/meta.js","./src/physics.js","./src/play.js","./src/portal.js","./src/routes.js","./src/scenery.js","./src/signals.js","./src/touch.js","./src/track.js","./src/trains.js","./src/util.js","./src/world.js","./vendor/three/build/three.module.js","./vendor/three/examples/jsm/loaders/RGBELoader.js","./vendor/three/examples/jsm/utils/BufferGeometryUtils.js"];
const STATIC = /\/(assets|vendor|node_modules)\//;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith('railsim-') && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/api/')) return;
  if (req.headers.has('range')) return;                                    // let the browser handle partial requests
  const put = (key) => (res) => { if (res.ok && res.status === 200) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(key, copy)); } return res; };
  if (req.mode === 'navigate') {
    const key = new URL('./index.html', self.registration.scope).href;
    e.respondWith(fetch(req).then(put(key)).catch(() => caches.match(key)));
  } else if (STATIC.test(url.pathname)) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then(put(req))));
  } else {
    e.respondWith(fetch(req).then(put(req)).catch(() => caches.match(req, { ignoreSearch: true })));
  }
});
