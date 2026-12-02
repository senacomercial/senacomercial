const CACHE = 'r14-app-v3';
const SHELL = [
  '/pages/retomada14/app',
  '/pages/retomada14/app/',
  '/pages/retomada14/app/index.html',
  '/pages/retomada14/app/app.css',
  '/pages/retomada14/app/app.js',
  '/pages/retomada14/app/manifest.webmanifest',
  '/pages/retomada14/app/icon-192.png',
  '/pages/retomada14/app/icon-512.png',
  '/pages/retomada14/app/instalar',
  '/pages/retomada14/app/instalar/index.html',
  '/pages/retomada14/quizz1/fontes/Lora.ttf',
  '/pages/retomada14/app/content/comum.json',
  '/pages/retomada14/app/content/biblioteca.json',
  '/pages/retomada14/app/content/retomada-14.json',
  '/pages/retomada14/app/content/baixo-impacto.json',
  '/pages/retomada14/app/content/arrancada-5.json',
  '/pages/retomada14/app/content/turbo-28.json',
  '/pages/retomada14/app/content/turbo-21.json'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    return Promise.all(SHELL.map(function (url) { return cache.add(url).catch(function () {}); }));
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) { return key !== CACHE; }).map(function (key) { return caches.delete(key); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.indexOf('/api/') === 0) return;
  event.respondWith((async function () {
    const cache = await caches.open(CACHE);
    if (event.request.mode === 'navigate') {
      try {
        const fresh = await fetch(event.request);
        if (fresh && fresh.ok) cache.put(event.request, fresh.clone());
        return fresh;
      } catch (err) {
        return (await cache.match(event.request))
          || (await cache.match('/pages/retomada14/app/index.html'))
          || (await cache.match('/pages/retomada14/app'));
      }
    }
    const hit = await cache.match(event.request);
    if (hit) return hit;
    const fresh = await fetch(event.request);
    if (fresh && fresh.ok) cache.put(event.request, fresh.clone());
    return fresh;
  })());
});
