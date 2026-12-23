/* Service worker: loads the newest version from the network, falls back to the cache offline. */
const CACHE = 'em-v4';
const CORE = ['./', 'manifest.webmanifest', 'favicon.svg', 'favicon.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('em-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  // every address of the app page (?..., index.html) is one copy; other pages (privacy) keep their own
  const app = req.mode === 'navigate' && /\/(index\.html)?$/.test(new URL(req.url).pathname);
  const key = app ? './' : req;
  // no-cache: always ask GitHub whether there is a newer version (cheap 304 when unchanged)
  e.respondWith(fetch(req, { cache: 'no-cache' }).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(key, copy)); }
    return res;
  }).catch(() => caches.match(key, { ignoreSearch: true }).then(r => r || caches.match('./'))));
});
